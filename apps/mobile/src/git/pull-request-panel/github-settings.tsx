import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { useState } from "react";
import { View, Text, TextInput } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspace } from "@/stores/session-store-hooks";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-context";
import { Choice, ui } from "./review-ui";
import { GithubDialog, useGithubText } from "./review-write";
import { modes, type Mode } from "./github";

type Account = {
  host: string;
  login: string;
  scopes?: string;
  resources: Record<string, { remaining: number; limit: number; reset: number }>;
};
function useModeLabels() {
  const tr = useGithubText();
  return {
    off: tr("Off", "关闭"),
    notify: tr("Notify", "仅通知"),
    autofix: tr("Fix CI", "自动修复 CI"),
    inherit: tr("Host default", "跟随主机"),
  };
}

export function GithubSettings({ serverId }: { serverId: string }) {
  const enabled = useSessionStore((s) => s.sessions[serverId]?.serverInfo?.features?.githubAccount);
  return enabled ? <HostOptions serverId={serverId} /> : null;
}
function HostOptions({ serverId }: { serverId: string }) {
  const { config, patchConfig } = useDaemonConfig(serverId);
  const client = useHostRuntimeClient(serverId);
  const tr = useGithubText();
  const labels = useModeLabels();
  const [open, setOpen] = useState(false);
  const [templates, setTemplates] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const options = config?.github;
  const save = async (values: NonNullable<typeof options>) => {
    setSaving(true);
    try {
      await patchConfig({ github: { ...options, ...values } });
      setOpen(false);
    } catch (error) {
      toast.error(String(error));
    } finally {
      setSaving(false);
    }
  };
  const account = useQuery({
    queryKey: ["github-account", serverId],
    enabled: !!client,
    retry: false,
    staleTime: 60000,
    queryFn: async () => {
      const result = await client?.githubAccount({});
      if (!result || result.error) throw new Error(result?.error?.message ?? "gh");
      return result.data as Account;
    },
  });
  return (
    <View style={[ui.card, ui.pad]}>
      <View style={ui.row}>
        <Text style={[ui.strong, ui.fill]}>
          GitHub · {account.data ? "@" + account.data.login + " · " + account.data.host : "gh"}
        </Text>
        <Button
          size="xs"
          variant="outline"
          loading={account.isFetching}
          onPress={() => void account.refetch()}
        >
          {tr("Refresh", "刷新")}
        </Button>
      </View>
      {account.error ? (
        <>
          <Text style={ui.warning}>{account.error.message}</Text>
          <Text dataSet={CODE_SURFACE_DATASET} selectable style={ui.mono}>
            gh auth login
          </Text>
        </>
      ) : null}
      {account.data?.scopes ? <Text style={ui.muted}>{account.data.scopes}</Text> : null}
      {["core", "graphql", "search"].map((key) => {
        const resource = account.data?.resources?.[key];
        if (!resource) return null;
        return (
          <View key={key} style={ui.row}>
            <Text dataSet={CODE_SURFACE_DATASET} style={[ui.mono, ui.fill]}>
              {key === "core" ? "REST" : key === "graphql" ? "GraphQL" : "Search"}
            </Text>
            <Text style={!resource.remaining ? ui.danger : ui.text}>
              {resource.remaining} / {resource.limit}
            </Text>
            <Text style={ui.muted}>
              {tr("Resets ", "重置于 ")}
              {new Date(resource.reset * 1000).toLocaleTimeString()}
            </Text>
          </View>
        );
      })}
      <Text style={ui.strong}>{tr("Follow pull requests", "自动跟进 PR")}</Text>
      <Text style={ui.muted}>
        {tr(
          "Report completed CI, requested changes and merges in the agent conversation. Repair runs stay local.",
          "在 Agent 对话里通知 CI 结果、修改请求和合并。自动修复只改本地，不提交或推送。",
        )}
      </Text>
      <View style={ui.wrap}>
        {modes.map((mode) => (
          <Choice
            key={mode}
            active={(options?.prFollow ?? "off") === mode}
            label={labels[mode]}
            onPress={() => {
              if (!saving) void save({ prFollow: mode });
            }}
          />
        ))}
      </View>
      <View style={ui.wrap}>
        <Text style={ui.muted}>
          {tr("Repairs per PR · once per commit", "每个 PR 修复上限 · 每次提交最多一次")}
        </Text>
        {[1, 2, 3, 5].map((count) => (
          <Choice
            key={count}
            active={count === (options?.maxAttempts ?? 1)}
            label={String(count)}
            onPress={() => {
              if (!saving) void save({ maxAttempts: count });
            }}
          />
        ))}
      </View>
      <Button
        size="sm"
        variant="outline"
        onPress={() => {
          setTemplates(options?.templates ?? {});
          setOpen(true);
        }}
      >
        {tr("Edit agent prompts", "编辑 Agent 提示词")}
      </Button>
      {open ? (
        <GithubDialog
          title={tr("Agent prompts", "Agent 提示词")}
          close={() => setOpen(false)}
          footer={
            <>
              <Button size="sm" variant="ghost" onPress={() => setTemplates({})}>
                {tr("Restore defaults", "恢复默认")}
              </Button>
              <View style={ui.fill} />
              <Button
                size="sm"
                loading={saving}
                onPress={() =>
                  void save({
                    templates: Object.fromEntries(
                      Object.entries(templates).filter(([, v]) => v.trim()),
                    ),
                  })
                }
              >
                {tr("Save", "保存")}
              </Button>
            </>
          }
        >
          <Text style={ui.muted}>
            {tr(
              "Placeholders refer to fields in the attached data. Empty prompts use the default.",
              "变量引用附件里的同名字段。留空使用默认提示词。",
            )}
          </Text>
          {Object.entries({
            ci: "CI · {pr} {checks} {logTail} {worktree}",
            review: "Review · {pr} {threads} {worktree}",
            issue: "Issue · {issue} {title} {body}",
          }).map(([key, title]) => (
            <View key={key} style={ui.column}>
              <Text dataSet={CODE_SURFACE_DATASET} style={ui.mono}>
                {title}
              </Text>
              <TextInput
                multiline
                style={ui.input}
                value={templates[key] ?? ""}
                onChangeText={(text) => setTemplates({ ...templates, [key]: text })}
              />
            </View>
          ))}
        </GithubDialog>
      ) : null}
    </View>
  );
}

export function FollowOptions({
  serverId,
  workspaceId,
}: {
  serverId: string;
  workspaceId: string;
}) {
  const enabled = useSessionStore(
    (s) => s.sessions[serverId]?.serverInfo?.features?.workspacePrFollowSet,
  );
  return enabled ? <FollowEditor serverId={serverId} workspaceId={workspaceId} /> : null;
}
function FollowEditor({ serverId, workspaceId }: { serverId: string; workspaceId: string }) {
  const tr = useGithubText();
  const labels = useModeLabels();
  const client = useHostRuntimeClient(serverId);
  const github = useWorkspace(serverId, workspaceId)?.github;
  const agents = useSessionStore((s) => s.sessions[serverId]?.agents);
  const choices = [...(agents?.values() ?? [])].filter(
    (agent) =>
      agent.workspaceId === workspaceId && !agent.archivedAt && agent.management !== "observed",
  );
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode | null>(null);
  const [agent, setAgent] = useState<string>();
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const save = async () => {
    if (!client || busy) return;
    setBusy(true);
    try {
      const res = await client.workspacePrFollowSet({ workspaceId, mode, agentId: agent });
      if (!res.accepted) throw new Error(tr("Workspace unavailable", "工作区不可用"));
      setOpen(false);
    } catch (e) {
      toast.error(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        size="xs"
        variant="ghost"
        onPress={() => {
          setMode(github?.prFollow ?? null);
          setAgent(github?.agentId ?? undefined);
          setOpen(true);
        }}
      >
        {tr("Follow · ", "跟进 · ")}
        {labels[github?.prFollow ?? "inherit"]}
      </Button>
      {open ? (
        <GithubDialog
          title={tr("Follow in this workspace", "当前工作区的自动跟进")}
          close={() => setOpen(false)}
          footer={
            <>
              <View style={ui.fill} />
              <Button size="sm" loading={busy} onPress={() => void save()}>
                {tr("Save", "保存")}
              </Button>
            </>
          }
        >
          <View style={ui.wrap}>
            {[null, ...modes].map((m) => (
              <Choice
                key={m ?? "inherit"}
                label={labels[m ?? "inherit"]}
                active={m === mode}
                onPress={() => setMode(m)}
              />
            ))}
          </View>
          <Text style={ui.muted}>
            {tr(
              "Unassigned repairs require a matching push by the agent. A designated agent must be idle. Nothing is pushed automatically.",
              "未指定 Agent 时，只有能确认推送了本次提交的 Agent 才能自动修复。指定后仅在空闲时执行，不自动推送。",
            )}
          </Text>
          <View style={ui.wrap}>
            <Choice
              label={tr("Automatic", "自动选择")}
              active={!agent}
              onPress={() => setAgent(undefined)}
            />
            {choices.map((a) => (
              <Choice
                key={a.id}
                label={a.title || a.id}
                active={a.id === agent}
                onPress={() => setAgent(a.id)}
              />
            ))}
          </View>
        </GithubDialog>
      ) : null}
    </>
  );
}
