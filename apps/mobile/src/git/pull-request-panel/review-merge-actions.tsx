import { useRef, useState, type ReactNode } from "react";
import { Text, TextInput, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ChevronDown } from "lucide-react-native";
import { useQueryClient } from "@tanstack/react-query";
import { useTimeAgo } from "@/hooks/use-time-ago";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/contexts/toast-context";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { invalidateCheckoutGitQueriesForClient } from "@/git/query-keys";
import { mergeMethodKey, useMergeMethodStore } from "@/git/merge-method-store";
import type { PrPaneData } from "./data";
import type { Summary } from "./review-model";
import { ui, useGithubText, followLink } from "./review-ui";

type Policy = NonNullable<Summary["merge"]>;
type Method = Policy["allowed"][number];
type Action =
  | "merge"
  | "ready"
  | "autoMerge"
  | "cancelAutoMerge"
  | "deleteHead"
  | "updateBranch"
  | "reopen";
type Form = { action: Action; method?: Method; title: string; body: string; head: string };
export type MergeTarget = {
  serverId: string;
  cwd: string;
  refresh?: () => void;
  workspace?: ReactNode;
  local: boolean;
  disabled?: boolean;
};
export function MergeActions({
  target,
  data,
  policy: p,
}: {
  target: MergeTarget;
  data: PrPaneData;
  policy: Policy;
}) {
  const { serverId, cwd, refresh, workspace, local } = target;
  const client = useHostRuntimeClient(serverId);
  const cache = useQueryClient();
  const tr = useGithubText();
  const { theme } = useUnistyles();
  const toast = useToast();
  const key = mergeMethodKey(serverId, data.url.split("/pull/")[0]);
  const remembered = useMergeMethodStore((s) => s.methods[key]);
  const setMethod = useMergeMethodStore((s) => s.setMethod);
  const method =
    p.allowed.find((m) => m.toLowerCase() === remembered) ??
    p.allowed.find((m) => m === p.preferred) ??
    p.allowed[0];
  const [update, setUpdate] = useState<Method>("MERGE");
  const [form, setForm] = useState<Form>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const time = useTimeAgo(p.at ? new Date(p.at) : null);
  const head = data.summary?.headSha;
  const disabled = pending || target.disabled || !head || !client;
  const names = {
    SQUASH: tr("Squash and merge", "Squash 并合并"),
    MERGE: tr("Create a merge commit", "创建合并提交"),
    REBASE: tr("Rebase and merge", "Rebase 并合并"),
  };
  const descriptions = {
    SQUASH: tr(
      "Combine all commits into one commit on the base branch.",
      "将所有提交压缩为一个提交，加入目标分支。",
    ),
    REBASE: tr(
      "Replay each commit on the base branch without a merge commit.",
      "将提交逐一应用到目标分支，不生成合并提交。",
    ),
    MERGE: tr("Keep all commits and add a merge commit.", "保留全部提交并创建一个合并提交。"),
  };
  const rebaseWarning = tr(
    "Rebasing rewrites the history of the source branch.",
    "Rebase 会改写来源分支的提交历史。",
  );
  const updateName = (m: Method) =>
    m === "REBASE"
      ? tr("Update with rebase", "用 Rebase 更新")
      : tr("Update with merge commit", "用合并提交更新");
  const start = (action: Action, m?: Method) => {
    if (disabled || !head) return;
    setError("");
    setForm({
      action,
      method: m,
      head,
      title: (m === "MERGE" ? p.mergeTitle : p.squashTitle) ?? data.title,
      body: (m === "MERGE" ? p.mergeBody : p.squashBody) ?? "",
    });
  };
  const edited = form?.action === "merge" && form.method !== "REBASE";
  const confirm = async () => {
    if (!form || !client || lock.current || disabled || form.head !== head) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      const result = await client.checkoutGithubChange({
        cwd,
        prNumber: data.number,
        expectedUrl: data.url,
        headSha: form.head,
        action: form.action,
        method: form.method,
        ...(edited ? { headline: form.title, body: form.body } : {}),
      });
      if (result.error) throw new Error(result.error.message);
      setForm(undefined);
      if (form.action === "updateBranch" && local)
        toast.show(
          tr("Branch updated. Sync your local workspace.", "远端分支已更新，请同步本地工作区。"),
        );
      refresh?.();
      await Promise.all([
        invalidateCheckoutGitQueriesForClient(cache, { serverId, cwd }),
        cache.invalidateQueries({ queryKey: ["github-work", serverId, cwd], refetchType: "none" }),
      ]);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(
        /HEAD_CHANGED|head (branch|sha|oid)|expected head/i.test(message)
          ? tr("New commits. Refresh and review again.", "有新提交，请刷新后再看")
          : message,
      );
    } finally {
      lock.current = false;
      setPending(false);
    }
  };
  const actionName = {
    merge:
      form?.method === "REBASE"
        ? tr("Confirm rebase and merge", "确认 Rebase 并合并")
        : form?.method === "SQUASH"
          ? tr("Confirm squash and merge", "确认 Squash 并合并")
          : tr("Confirm merge", "确认合并"),
    ready: tr("Ready for review", "转为可评审"),
    autoMerge: tr("Enable auto-merge", "启用自动合并"),
    cancelAutoMerge: tr("Disable auto-merge", "取消自动合并"),
    deleteHead: tr("Delete branch", "删除分支"),
    reopen: tr("Reopen pull request", "重新打开"),
    updateBranch: tr("Update branch", "更新分支"),
  };
  const action = (name: Action) => (
    <Button
      size="sm"
      variant={name === "deleteHead" ? "outline" : "default"}
      disabled={disabled}
      onPress={() => start(name)}
    >
      {actionName[name]}
    </Button>
  );
  function split(branch: boolean, automatic = false) {
    const current = branch ? update : method;
    if (!current)
      return (
        <Text style={ui.muted}>{tr("No merge methods available.", "没有可用的合并方式。")}</Text>
      );
    const choices: Method[] = branch ? ["MERGE", "REBASE"] : p.allowed;
    const blocked = !branch && !automatic && !["CLEAN", "UNSTABLE"].includes(p.state);
    return (
      <View style={[ui.row, { gap: 1 }]}>
        <Button
          testID={branch ? "gh-update" : "gh-merge"}
          size="sm"
          variant={branch ? "outline" : "default"}
          disabled={disabled || blocked}
          onPress={() =>
            start(branch ? "updateBranch" : automatic ? "autoMerge" : "merge", current)
          }
        >
          {branch ? actionName.updateBranch : automatic ? actionName.autoMerge : names[current]}
        </Button>
        {choices.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              testID={branch ? "gh-update-options" : "gh-merge-options"}
              disabled={!!disabled}
              accessibilityRole="button"
              accessibilityLabel={
                branch ? tr("Update method", "更新方式") : tr("Merge method", "合并方式")
              }
              style={() => [s.trigger, branch && s.secondary]}
            >
              <ChevronDown color={branch ? theme.colors.foreground : "#fff"} size={15} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align={branch ? "end" : "start"} width={316}>
              {choices.map((m) => (
                <DropdownMenuItem
                  key={m}
                  selected={m === current}
                  showSelectedCheck
                  description={
                    branch
                      ? m === "REBASE"
                        ? rebaseWarning
                        : tr("Merge the base into the source branch.", "将目标分支合入来源分支。")
                      : descriptions[m]
                  }
                  onSelect={() =>
                    branch
                      ? setUpdate(m)
                      : setMethod(
                          key,
                          m === "MERGE" ? "merge" : m === "REBASE" ? "rebase" : "squash",
                        )
                  }
                >
                  {branch ? updateName(m) : names[m]}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </View>
    );
  }
  const link = (text: string, suffix = "") => (
    <Button size="xs" variant="outline" onPress={() => followLink(data.url + suffix)}>
      {text}
    </Button>
  );
  const immediate = ["CLEAN", "UNSTABLE"].includes(p.state);
  const behind = p.state === "BEHIND";
  const canAuto = p.canEnableAuto && !immediate;
  const section = () => {
    if (data.state === "merged")
      return (
        <>
          <Text style={ui.strong}>
            {tr("Pull request successfully merged and closed", "已成功合并并关闭")}
          </Text>
          <Text style={ui.muted}>
            {[p.by, time, p.oid?.slice(0, 7)].filter(Boolean).join(" · ")}
          </Text>
          <View style={ui.wrap}>
            {p.canDelete ? action("deleteHead") : null}
            {link(tr("Revert on GitHub", "在 GitHub 上还原"))}
          </View>
        </>
      );
    if (data.state === "closed")
      return (
        <>
          <Text style={ui.strong}>{tr("Closed without merging", "已关闭，未合并")}</Text>
          {p.canReopen ? action("reopen") : null}
        </>
      );
    if (data.state === "draft")
      return p.canReady ? (
        action("ready")
      ) : (
        <Text style={ui.muted}>{tr("This pull request is a draft.", "此 PR 仍是草稿。")}</Text>
      );
    return (
      <>
        {behind ? (
          <View style={ui.wrap}>
            <Text style={[ui.strong, ui.fill]}>
              {tr("This branch is behind the base branch", "此分支落后于目标分支")}
            </Text>
            {p.canUpdate ? split(true) : null}
          </View>
        ) : null}
        {p.state === "DIRTY" ? (
          <View style={ui.wrap}>
            {link(tr("Resolve conflicts on GitHub", "在 GitHub 上解决冲突"), "/conflicts")}
            {local ? workspace : null}
          </View>
        ) : null}
        {p.state === "BLOCKED" ? (
          <View style={ui.wrap}>
            <Text style={ui.muted}>
              {tr("Branch protection requirements are not met.", "尚未满足分支保护要求。")}
            </Text>
            {link(tr("Manage on GitHub", "在 GitHub 上处理"))}
          </View>
        ) : null}
        {!immediate && !["BLOCKED", "BEHIND", "DIRTY"].includes(p.state) ? (
          <Text style={ui.muted}>
            {tr(
              "Waiting for GitHub to determine mergeability.",
              "正在等待 GitHub 确认可合并状态。",
            )}
          </Text>
        ) : null}
        {p.autoMethod ? (
          <View style={ui.wrap}>
            <Text style={ui.text}>
              {tr("Auto-merge enabled by ", "自动合并已由以下用户启用 ")}
              {p.autoBy ?? "GitHub"}
            </Text>
            {p.canDisableAuto ? action("cancelAutoMerge") : null}
          </View>
        ) : null}
        {!p.write ? (
          <Text style={ui.muted}>
            {tr("Only users with write access can merge.", "只有有写权限的人可以合并")}
          </Text>
        ) : !p.autoMethod || immediate ? (
          split(false, canAuto)
        ) : null}
      </>
    );
  };
  return (
    <View style={s.panel}>
      {form ? (
        <View testID="gh-confirm-form" style={ui.column}>
          {edited ? (
            <>
              <TextInput
                accessibilityLabel={tr("Commit title", "提交标题")}
                testID="gh-merge-title"
                editable={!pending}
                value={form.title}
                style={ui.input}
                onChangeText={(title) => setForm({ ...form, title })}
              />
              <TextInput
                multiline
                accessibilityLabel={tr("Commit message", "提交说明")}
                placeholder={tr("Commit message (optional)", "提交说明（可选）")}
                placeholderTextColor={theme.colors.foregroundMuted}
                editable={!pending}
                value={form.body}
                style={[ui.input, { minHeight: 96, textAlignVertical: "top" }]}
                onChangeText={(body) => setForm({ ...form, body })}
              />
            </>
          ) : (
            <Text style={ui.text}>
              {form.action === "updateBranch"
                ? form.method === "REBASE"
                  ? rebaseWarning
                  : updateName("MERGE")
                : form.method
                  ? descriptions[form.method]
                  : actionName[form.action]}{" "}
              · #{data.number} · {form.head.slice(0, 7)}
            </Text>
          )}
          {form.head !== head ? (
            <Text style={ui.danger}>
              {tr("New commits. Refresh and review again.", "有新提交，请刷新后再看")}
            </Text>
          ) : error ? (
            <Text style={ui.danger}>{error}</Text>
          ) : null}
          <View style={ui.wrap}>
            <Button
              testID="gh-confirm"
              variant={form.action === "deleteHead" ? "destructive" : "default"}
              loading={pending}
              disabled={disabled || form.head !== head || (edited && !form.title.trim())}
              size="sm"
              onPress={() => void confirm()}
            >
              {actionName[form.action]}
            </Button>
            <Button
              testID="gh-cancel"
              disabled={pending}
              size="sm"
              variant="outline"
              onPress={() => setForm(undefined)}
            >
              {tr("Cancel", "取消")}
            </Button>
          </View>
        </View>
      ) : (
        section()
      )}
    </View>
  );
}
const s = StyleSheet.create((theme) => ({
  panel: { padding: 14, gap: 10, alignItems: "stretch" },
  trigger: {
    width: 30,
    height: 31,
    borderTopRightRadius: 6,
    borderBottomRightRadius: 6,
    backgroundColor: theme.colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  secondary: {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: 1,
  },
}));
