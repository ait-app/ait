import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { HubShare } from "@ait/client/internal/hub";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ArrowUp, ChevronLeft, MessageSquareText, RefreshCw } from "lucide-react-native";
import { PermissionBadge, ShareField, ui, SectionHeading } from "./share-ui";

import { FormTextInput } from "@/components/ui/form-field";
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
  const { t, i18n } = useTranslation();
  const [provider, setProvider] = useState<Provider>("codex");
  const [workspaceId, setWorkspace] = useState("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<
    { id: string; title: string; status: string; createdAt?: string }[]
  >([]);
  const [version, refresh] = useState(0);
  const [reset, clear] = useState(0);
  useEffect(() => {
    let active = true;
    if (!client) return;
    setError(null);
    void client
      .listSharedTasks()
      .then((result) => {
        if (active) setTasks(result.tasks);
      })
      .catch(() => {
        if (active) setError(t("sharing.listError"));
      });
    return () => {
      active = false;
    };
  }, [client, t, version]);
  async function submit() {
    if (!client || busy || !prompt.trim()) return;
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
      refresh((n) => n + 1);
    } catch {
      setError(t("sharing.updateError"));
    } finally {
      setBusy(false);
    }
  }
  const disabled = busy || !client || !prompt.trim();
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={styles.container}
    >
      <View style={[ui.row, ui.line, styles.header]}>
        <Pressable
          hitSlop={10}
          accessibilityLabel={t("common.back")}
          accessibilityRole="button"
          onPress={onBack}
        >
          <ChevronLeft size={20} color={theme.colors.foreground} />
        </Pressable>
        <View style={ui.fill}>
          <Text style={styles.title} numberOfLines={1}>
            {share.displayName || share.hostName}
          </Text>
          <Text style={ui.meta} numberOfLines={1}>
            {share.hostName} · {t("sharing.title")}
          </Text>
        </View>
        <PermissionBadge permission={share.permission} />
      </View>
      <View style={styles.body}>
        <ScrollView
          style={ui.fill}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
        >
          <View style={[ui.group, ui.panel, styles.notice]}>
            <MessageSquareText size={15} color={theme.colors.foregroundMuted} />
            <Text style={[ui.fill, styles.hint]}>{t("sharing.submitHint")}</Text>
          </View>
          <SectionHeading title={t("sharing.ownTasks")}>
            <Pressable
              disabled={!client || busy}
              accessibilityLabel={t("sharing.refresh")}
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => refresh((n) => n + 1)}
            >
              <RefreshCw size={14} color={theme.colors.foregroundMuted} />
            </Pressable>
          </SectionHeading>
          {tasks.length > 0 && (
            <View style={[ui.group, ui.panel]}>
              {tasks.map((task, index) => (
                <View key={task.id} style={[styles.task, index !== tasks.length - 1 && ui.line]}>
                  <View style={ui.row}>
                    <Text style={[ui.meta, ui.fill]}>
                      {taskTime(task.createdAt, i18n.resolvedLanguage)}
                    </Text>
                    {task.status === "running" && <View style={styles.dot} />}
                    <Text
                      style={[
                        ui.meta,
                        task.status === "running" && ui.positive,
                        task.status === "error" && ui.danger,
                      ]}
                    >
                      {t(`sharing.taskStatus.${task.status}`)}
                    </Text>
                  </View>
                  <Text style={ui.text}>{task.title || task.id}</Text>
                </View>
              ))}
            </View>
          )}
        </ScrollView>
        <View style={styles.footer}>
          {!client || error ? (
            <Text style={ui.danger} accessibilityRole="alert">
              {!client ? t("sharing.hostUnavailable") : error}
            </Text>
          ) : null}
          {share.resourceKind !== "workspace" && (
            <FormTextInput
              accessibilityLabel={t("sharing.scope.workspace")}
              placeholder="Workspace ID"
              onChangeText={setWorkspace}
              autoCapitalize="none"
            />
          )}
          <View style={[ui.panel, ui.compose]}>
            <FormTextInput
              resetKey={reset}
              initialValue={prompt}
              editable={!busy}
              multiline
              size="sm"
              style={ui.input}
              accessibilityLabel={t("sharing.prompt")}
              placeholder={t("sharing.prompt")}
              onChangeText={setPrompt}
            />
            <View style={ui.row}>
              <ShareField<Provider>
                compact
                disabled={busy}
                label="Provider"
                value={provider}
                options={[
                  { value: "codex", label: "Codex" },
                  { value: "claude", label: "Claude" },
                ]}
                onChange={setProvider}
              />
              <View style={ui.fill} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("sharing.submit")}
                disabled={disabled}
                style={[ui.send, busy && styles.busy]}
                onPress={() => void submit()}
              >
                <ArrowUp
                  size={18}
                  color={disabled ? theme.colors.foregroundMuted : theme.colors.surface0}
                />
              </Pressable>
            </View>
          </View>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}
const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, backgroundColor: theme.colors.surface0 },
  header: { paddingHorizontal: 16, paddingVertical: 8, gap: 16, minHeight: 58 },
  title: {
    fontWeight: theme.fontWeight.semibold,
    fontSize: 16,
    lineHeight: 21,
    color: theme.colors.foreground,
  },
  body: { width: "100%", maxWidth: 840, alignSelf: "center", flex: 1 },
  list: { padding: 16 },
  notice: {
    flexDirection: "row",
    padding: 12,
    gap: 10,
    marginBottom: 17,
    borderColor: theme.colors.borderAccent,
  },
  hint: { fontSize: 13, lineHeight: 20, color: theme.colors.foregroundMuted },
  task: { paddingVertical: 13, paddingHorizontal: 12, gap: 2 },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.accentBright,
    marginEnd: -4,
  },
  footer: { padding: 12, paddingBottom: 22, gap: 8 },
  busy: { opacity: 0.6 },
}));
