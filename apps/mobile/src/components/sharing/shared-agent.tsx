import { randomUUID } from "expo-crypto";
import { useEffect, useRef, useState } from "react";
import { FormTextInput } from "@/components/ui/form-field";
import { Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { HubShare } from "@ait/client/internal/hub";
import type { FetchAgentTimelinePayload } from "@ait/client/internal/daemon-client";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { SettingsRow } from "@/components/settings";
import { AuthorLine } from "./author-line";
import { ui } from "./share-ui";
import { ArrowUp, Lock, RefreshCw } from "lucide-react-native";
import { useHostRuntimeClient } from "@/runtime/host-runtime";

// The page is intentionally independent of the workspace directory. Opening this
// timeline must never require listing a parent workspace or any sibling sessions.
export function SharedAgent({ share }: { share: HubShare }) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const client = useHostRuntimeClient(`shared:${share.shareId}`);
  const [open, setOpen] = useState(false);
  const [version, refresh] = useState(0);
  const [page, setPage] = useState<FetchAgentTimelinePayload | null>(null);
  const [failed, setFailed] = useState(false);
  const writable = share.permission === "read_write";
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const [reset, clear] = useState(0);
  const retry = useRef<{ text: string; messageId: string } | null>(null);
  async function send() {
    const text = draft.trim();
    if (!client || !writable || sending || !text || text.startsWith("/")) return;
    setSending(true);
    setSendFailed(false);
    try {
      if (retry.current?.text !== text) retry.current = { text, messageId: randomUUID() };
      await client.sendAgentMessage(share.resourceKey, text, {
        messageId: retry.current.messageId,
      });
      retry.current = null;
      setDraft("");
      clear((n) => n + 1);
      refresh((n) => n + 1);
    } catch {
      setSendFailed(true);
    } finally {
      setSending(false);
    }
  }
  useEffect(() => {
    setPage(null);
    setFailed(false);
    if (!open || !client) return;
    let active = true;
    void client
      .fetchAgentTimeline(share.resourceKey, { limit: 100 })
      .then((value) => {
        if (active) setPage(value);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [client, share.resourceKey, open, version]);
  const disabled = !client || !draft.trim() || draft.trim().startsWith("/") || sending;
  const title = share.displayName || share.resourceKey;
  async function older() {
    if (!client || !page?.startCursor) return;
    try {
      const result = await client.fetchAgentTimeline(share.resourceKey, {
        direction: "before",
        cursor: page.startCursor,
        limit: 100,
      });
      setPage((current) =>
        current === page && result.epoch === page.epoch
          ? { ...result, entries: [...result.entries, ...page.entries] }
          : current,
      );
    } catch {
      setFailed(true);
    }
  }
  return (
    <SettingsRow label={title} hint={t("sharing.agentOnly")}>
      <Button disabled={!client} variant="outline" size="sm" onPress={() => setOpen(true)}>
        {t("sharing.openAgent")}
      </Button>
      {open ? (
        <AdaptiveModalSheet
          visible
          onClose={() => setOpen(false)}
          header={{
            title,
            actions: (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("sharing.refresh")}
                hitSlop={8}
                onPress={() => refresh((n) => n + 1)}
              >
                <RefreshCw size={15} color={theme.colors.foregroundMuted} />
              </Pressable>
            ),
          }}
          desktopMaxWidth={700}
        >
          <ScrollView style={styles.history}>
            {failed ? <Text style={styles.text}>{t("sharing.loadError")}</Text> : null}
            {page?.hasOlder ? (
              <Button onPress={() => void older()} variant="ghost">
                {t("importSession.sessionPreview.loadOlder")}
              </Button>
            ) : null}
            {page?.entries.map(({ item, seqStart }) => {
              if (item.type !== "user_message" && item.type !== "assistant_message") return null;
              if (item.type === "assistant_message")
                return (
                  <Text key={seqStart} selectable style={[styles.text, styles.reply]}>
                    {item.text}
                  </Text>
                );
              return (
                <View key={seqStart} style={styles.message}>
                  <View style={[styles.user, item.author?.kind === "guest" && styles.guest]}>
                    <Text selectable style={styles.text}>
                      {item.text}
                    </Text>
                  </View>
                  {item.author && <AuthorLine author={item.author} owner={share.owner} />}
                </View>
              );
            })}
          </ScrollView>
          {writable ? (
            <View style={styles.compose}>
              <Text style={styles.author}>{t("sharing.agentWrite")}</Text>
              <View style={[ui.compose, ui.panel]}>
                <FormTextInput
                  size="sm"
                  style={ui.input}
                  resetKey={reset}
                  initialValue={draft}
                  editable={!sending}
                  multiline
                  accessibilityLabel={t("composer.input.sendMessage")}
                  placeholder={t("composer.placeholders.fallback")}
                  onChangeText={setDraft}
                />
                {sendFailed ? <Text style={styles.text}>{t("sharing.agentSendError")}</Text> : null}
                <View style={ui.row}>
                  <View style={ui.fill} />
                  <Pressable
                    disabled={disabled}
                    accessibilityRole="button"
                    accessibilityLabel={t("composer.input.send")}
                    style={ui.send}
                    onPress={() => void send()}
                  >
                    <ArrowUp
                      size={18}
                      color={disabled ? theme.colors.foregroundMuted : theme.colors.surface0}
                    />
                  </Pressable>
                </View>
              </View>
            </View>
          ) : (
            <View style={[ui.row, ui.panel, styles.locked]}>
              <Lock size={16} color={theme.colors.foregroundMuted} />
              <View style={ui.fill}>
                <Text style={ui.heading}>{t("sharing.role.read")}</Text>
                <Text style={ui.meta}>{t("sharing.agentOnly")}</Text>
              </View>
            </View>
          )}
        </AdaptiveModalSheet>
      ) : null}
    </SettingsRow>
  );
}
const styles = StyleSheet.create((theme) => ({
  message: { alignItems: "flex-end", marginTop: 12 },
  locked: {
    padding: 16,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: theme.colors.surface3,
  },
  history: { maxHeight: 520, flexShrink: 1 },
  compose: { gap: theme.spacing[2], paddingTop: theme.spacing[3] },
  author: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginBottom: theme.spacing[1],
  },
  text: { color: theme.colors.foreground, fontSize: 15, lineHeight: 22 },
  user: {
    maxWidth: "90%",
    padding: theme.spacing[4],
    borderRadius: 16,
    backgroundColor: theme.colors.surface3,
  },
  guest: {
    borderWidth: 1,
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.linkChip,
  },
  reply: { paddingVertical: theme.spacing[6] },
}));
