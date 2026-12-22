import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { useState } from "react";
import { Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useSettings } from "@/hooks/use-settings";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { selectAgentTurnPresentation, useSessionStore } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { generateDraftId, buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { dispatchComposerAgentMessage } from "@/composer/actions";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { promptContext, type Handoff, type Summary } from "./review-model";
import { Choice, ui } from "./review-ui";

export function DispatchPreview({
  serverId,
  cwd,
  workspaceId,
  summary,
  request,
  close,
}: {
  serverId: string;
  cwd: string;
  workspaceId?: string | null;
  summary: Summary;
  request: Handoff;
  close: () => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const behavior = useSettings((s) => s.sendBehavior);
  const agents = useSessionStore((s) => s.sessions[serverId]?.agents);
  const candidates = Array.from(agents?.values() ?? [])
    .filter(
      (a) =>
        !a.archivedAt &&
        a.management !== "observed" &&
        (workspaceId ? a.workspaceId === workspaceId : a.cwd === cwd),
    )
    .sort((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime());
  const [recipient, setRecipient] = useState(candidates[0]?.id ?? "");
  const agent = candidates.find((a) => a.id === recipient);
  const [sending, setSending] = useState(false);
  const [push, setPush] = useState(false);
  const { config } = useDaemonConfig(serverId);
  const [custom, setCustom] = useState<string>();
  const instructions =
    custom ??
    config?.github?.templates?.[request.kind] ??
    (request.kind === "ci"
      ? i18n.language.startsWith("zh")
        ? "修复这个 PR 上选中的失败检查。"
        : "Fix the selected failing CI checks."
      : t("review.feedback.prompt"));
  const [excluded, setExcluded] = useState<number[]>([]);
  const selected: Handoff =
    request.kind === "ci"
      ? { kind: "ci", items: request.items.filter((_, i) => !excluded.includes(i)) }
      : request;
  const context = promptContext(
    summary.url,
    summary.headSha,
    cwd,
    selected,
    i18n.language,
    push,
    instructions.trim(),
  );
  const send = async () => {
    if (sending || !instructions.trim() || !selected.items.length) return;
    const text = context;
    if (!recipient && workspaceId) {
      const draftId = generateDraftId();
      const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
      if (!workspaceKey) return;
      const draftKey = buildDraftStoreKey({ serverId, agentId: "", draftId });
      const tabId = useWorkspaceLayoutStore
        .getState()
        .openTab({ workspaceKey, target: { kind: "draft", draftId }, intent: "reveal" });
      if (!tabId) {
        toast.error(t("review.feedback.failed"));
        return;
      }
      useDraftStore.getState().editDraftText({ draftKey, text });
      close();
      return;
    }
    if (!agent || !client || !connected) return;
    setSending(true);
    try {
      const activeTurnBehavior = behavior === "steer" ? "steer" : "interrupt";
      await dispatchComposerAgentMessage({
        client,
        agentId: agent.id,
        text,
        attachments: [],
        encodeImages: async () => [],
        submission: createMessageSubmissionWriter(serverId),
        activeTurnBehavior,
        activeTurnId:
          activeTurnBehavior === "steer"
            ? (selectAgentTurnPresentation(useSessionStore.getState().sessions[serverId], agent.id)
                .turnId ?? undefined)
            : undefined,
      });
      toast.show(t("review.feedback.sent", { recipient: agent.title ?? agent.id }), {
        variant: "success",
      });
      close();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("review.feedback.failed"));
      setSending(false);
    }
  };
  return (
    <Modal
      transparent
      visible
      onRequestClose={() => {
        if (!sending) close();
      }}
    >
      <View style={styles.backdrop}>
        <View style={[ui.card, styles.modal]}>
          <View style={ui.bar}>
            <Text style={ui.strong}>{t("workspace.git.pr.reviewPage.sendAgent")}</Text>
            <Text style={ui.muted}>
              PR #{summary.url.split("/").pop()} · {summary.headSha.slice(0, 7)} ·{" "}
              {selected.items.length}/{request.items.length}
            </Text>
          </View>
          <ScrollView contentContainerStyle={ui.pad} keyboardShouldPersistTaps="handled">
            <Text style={ui.strong}>{t("review.feedback.chooseAgent")}</Text>
            <View style={ui.wrap}>
              {candidates.map((a) => (
                <Choice
                  key={a.id}
                  active={recipient === a.id}
                  label={a.title || a.id}
                  onPress={() => setRecipient(a.id)}
                />
              ))}
              {workspaceId ? (
                <Choice
                  active={!recipient}
                  label={t("workspace.git.pr.reviewPage.newAgent")}
                  onPress={() => setRecipient("")}
                />
              ) : null}
            </View>
            {request.kind === "ci" ? (
              <View style={ui.column}>
                <Text style={ui.strong}>{t("workspace.git.pr.sections.checks")}</Text>
                {request.items.map((item, i) => (
                  <Pressable
                    key={i}
                    testID={"pr-include-job-" + i}
                    disabled={sending}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: !excluded.includes(i) }}
                    style={ui.row}
                    onPress={() =>
                      setExcluded((previous) =>
                        previous.includes(i) ? previous.filter((id) => id !== i) : [...previous, i],
                      )
                    }
                  >
                    <Text style={ui.text}>
                      {excluded.includes(i) ? "☐" : "☑"}{" "}
                      {[item.workflow, item.name].filter(Boolean).join(" / ")}
                    </Text>
                    <View style={ui.fill} />
                    <Text style={ui.muted}>
                      {item.logTail
                        ? t("workspace.git.pr.reviewPage.logLines", {
                            count: item.logTail.split("\n").length,
                          })
                        : "—"}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <Text style={ui.strong}>{t("workspace.git.pr.reviewPage.prompt")}</Text>
            <TextInput
              multiline
              editable={!sending}
              value={instructions}
              onChangeText={setCustom}
              style={[ui.input, styles.editor]}
            />
            <Choice
              label={
                i18n.language.startsWith("zh")
                  ? "修完后提交并推送（会触发新一轮 CI）"
                  : "Commit and push after verification (starts a new CI run)"
              }
              active={push}
              onPress={() => setPush(!push)}
            />
            <Text dataSet={CODE_SURFACE_DATASET} selectable style={ui.mono}>
              {context}
            </Text>
          </ScrollView>
          <View style={ui.bar}>
            <View style={ui.fill} />
            <Button size="sm" variant="ghost" onPress={close} disabled={sending}>
              {t("common.actions.cancel")}
            </Button>
            <Button
              size="sm"
              testID="pr-send-confirm"
              loading={sending}
              disabled={
                sending ||
                !selected.items.length ||
                !instructions.trim() ||
                (recipient ? !agent || !client || !connected : !workspaceId)
              }
              onPress={() => void send()}
            >
              {t(
                recipient
                  ? "workspace.git.pr.reviewPage.sendAgent"
                  : "workspace.git.pr.reviewPage.newAgent",
              )}
            </Button>
          </View>
        </View>
      </View>
    </Modal>
  );
}
const styles = StyleSheet.create(() => ({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  modal: { maxHeight: "90%", width: "100%", maxWidth: 690 },
  editor: { minHeight: 74, textAlignVertical: "top" },
}));
