import { settingsStyles } from "@/styles/settings";
import { useSharePoll } from "./use-share-poll";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { HubShare } from "@ait/client/internal/hub";
import { Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ArrowUp, Bot, MessageSquareText } from "lucide-react-native";
import { SharedPage, composerStyles } from "./shared-page";
import { SettingsSection } from "@/components/settings";
import { ShareField } from "./share-ui";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { useHostRuntimeClient } from "@/runtime/host-runtime";

type Provider = "codex" | "claude";
function taskTime(value: string | undefined, locale: string | undefined) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const offset =
    date.toDateString() === today.toDateString()
      ? 0
      : date.toDateString() === yesterday.toDateString()
        ? -1
        : null;
  const day =
    offset !== null && typeof Intl.RelativeTimeFormat === "function"
      ? new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(offset, "day")
      : date.toLocaleDateString(locale);
  return day + " " + date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
}

export function TaskInbox({ share, onBack }: { share: HubShare; onBack: () => void }) {
  const { theme } = useUnistyles();
  const client = useHostRuntimeClient(`shared:${share.shareId}`);
  const canSubmit = client?.getLastServerInfoMessage()?.shareCapabilities?.submitTask === true;
  const { t, i18n } = useTranslation();
  const [provider, setProvider] = useState<Provider>("codex");
  const [workspaceId, setWorkspace] = useState("");
  const [prompt, setPrompt] = useState("");
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<
    { id: string; title: string; status: string; createdAt?: string }[]
  >([]);
  const [listFailed, setListFailed] = useState(false);
  const [reset, clear] = useState(0);
  const refresh = useSharePoll(
    client,
    share.shareId,
    (connection) => connection.listSharedTasks(),
    (result) => {
      setTasks(result.tasks);
      setListFailed(false);
      return result.tasks.some(
        (task) => task.status === "running" || task.status === "initializing",
      );
    },
    () => setListFailed(true),
  );
  async function submit() {
    if (!client || !canSubmit || busy || !prompt.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { id } = await client.submitSharedTask({
        prompt: prompt.trim(),
        provider,
        workspaceId: workspaceId.trim() || undefined,
      });
      setTasks((current) => [
        {
          id,
          title: prompt.trim().split("\n")[0],
          status: "initializing",
          createdAt: new Date().toISOString(),
        },
        ...current,
      ]);
      clear((n) => n + 1);
      setPrompt("");
      refresh();
    } catch {
      setError(t("sharing.updateError"));
    } finally {
      setBusy(false);
    }
  }
  const disabled = busy || !canSubmit || !prompt.trim();
  return (
    <SharedPage share={share} onBack={onBack}>
      <ScrollView
        style={styles.fill}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[settingsStyles.panel, styles.notice]}>
          <MessageSquareText
            size={15}
            color={theme.colors.foregroundMuted}
            style={styles.noticeIcon}
          />
          <Text style={[styles.fill, styles.hint]}>{t("sharing.submitHint")}</Text>
        </View>
        <SettingsSection title={t("sharing.ownTasks")}>
          {tasks.length > 0 ? (
            <View style={[settingsStyles.panel]}>
              {tasks.map((task, index) => (
                <View key={task.id} style={[styles.task, index > 0 && settingsStyles.rowBorder]}>
                  <View style={settingsStyles.sectionHeader}>
                    <Text style={[settingsStyles.rowHint, styles.fill, styles.taskDate]}>
                      {taskTime(task.createdAt, i18n.resolvedLanguage)}
                    </Text>
                    <View style={styles.statusRow}>
                      {(task.status === "running" ||
                        task.status === "initializing" ||
                        task.status === "error") && (
                        <View
                          style={[
                            styles.dot,
                            task.status === "running" && styles.dotRunning,
                            task.status === "initializing" && styles.dotStarting,
                            task.status === "error" && styles.dotError,
                          ]}
                        />
                      )}
                      <Text
                        style={[
                          styles.statusText,
                          task.status === "running" && styles.running,
                          task.status === "initializing" && styles.starting,
                          task.status === "error" && settingsStyles.rowError,
                        ]}
                      >
                        {t(`sharing.taskStatus.${task.status}`)}
                      </Text>
                    </View>
                  </View>
                  <Text style={settingsStyles.rowTitle}>{task.title || t("sharing.submit")}</Text>
                </View>
              ))}
            </View>
          ) : (
            <View style={[settingsStyles.panel, styles.emptyCard]}>
              <Text style={settingsStyles.rowHint}>{t("sharing.prompt")}</Text>
            </View>
          )}
        </SettingsSection>
      </ScrollView>
      <View style={styles.footer}>
        {!client || error || listFailed ? (
          <Text style={[settingsStyles.rowError, styles.errorText]} accessibilityRole="alert">
            {!client ? t("sharing.hostUnavailable") : (error ?? t("sharing.listError"))}
          </Text>
        ) : null}
        {share.resourceKind !== "workspace" && (
          <Field label={t("sharing.scope.workspace")}>
            <FormTextInput
              size="sm"
              accessibilityLabel={t("sharing.scope.workspace")}
              placeholder="Workspace ID"
              onChangeText={setWorkspace}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </Field>
        )}
        <View
          style={[
            settingsStyles.panel,
            composerStyles.compose,
            focused && composerStyles.composeFocused,
          ]}
        >
          <FormTextInput
            resetKey={reset}
            initialValue={prompt}
            editable={!busy}
            multiline
            size="sm"
            style={composerStyles.input}
            accessibilityLabel={t("sharing.prompt")}
            placeholder={t("sharing.prompt")}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChangeText={setPrompt}
          />
          <View style={settingsStyles.sectionHeader}>
            <ShareField<Provider>
              compact
              disabled={busy}
              label="Provider"
              value={provider}
              leading={<Bot size={13} color={theme.colors.foregroundMuted} />}
              options={[
                { value: "codex", label: "Codex" },
                { value: "claude", label: "Claude" },
              ]}
              onChange={setProvider}
            />
            <View style={styles.fill} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("sharing.submit")}
              disabled={disabled}
              style={({ pressed }) => [
                composerStyles.send,
                disabled && composerStyles.sendDisabled,
                busy && styles.busy,
                !disabled && pressed && styles.pressed,
              ]}
              onPress={() => void submit()}
            >
              <ArrowUp
                size={17}
                color={disabled ? theme.colors.foregroundMuted : theme.colors.accentForeground}
              />
            </Pressable>
          </View>
        </View>
      </View>
    </SharedPage>
  );
}
const styles = StyleSheet.create((theme) => ({
  list: { padding: 16 },
  notice: {
    flexDirection: "row",
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    marginBottom: 18,
  },
  running: { color: theme.colors.statusSuccess },
  starting: { color: theme.colors.statusWarning },
  noticeIcon: { marginTop: 2, flexShrink: 0 },
  hint: { fontSize: 13, lineHeight: 19, color: theme.colors.foregroundMuted },
  task: { paddingVertical: 12, paddingHorizontal: 14, gap: 4 },
  taskDate: { fontVariant: ["tabular-nums"] },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
  statusText: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
    lineHeight: 16,
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
  dotRunning: { backgroundColor: theme.colors.statusDotSuccess },
  dotStarting: { backgroundColor: theme.colors.statusDotWarning },
  dotError: { backgroundColor: theme.colors.statusDotDanger },
  emptyCard: { paddingHorizontal: 14, paddingVertical: 16 },
  errorText: { fontSize: theme.fontSize.sm },
  footer: { padding: 14, paddingBottom: 20, gap: 10 },
  busy: { opacity: 0.6 },
  fill: { flex: 1, minWidth: 0 },
  pressed: { opacity: 0.8 },
}));
