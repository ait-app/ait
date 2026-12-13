import { randomUUID } from "expo-crypto";
import { useEffect, useRef, useState } from "react";
import { FormTextInput } from "@/components/ui/form-field";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { HubShare } from "@ait/client/internal/hub";
import type { FetchAgentTimelinePayload } from "@ait/client/internal/daemon-client";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { SettingsRow } from "@/components/settings";
import { authorLabel } from "@/sharing/author";
import { useHostRuntimeClient } from "@/runtime/host-runtime";

// The page is intentionally independent of the workspace directory. Opening this
// timeline must never require listing a parent workspace or any sibling sessions.
export function SharedAgent({ share }: { share: HubShare }) {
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
          header={{ title }}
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
              const author =
                item.type === "assistant_message"
                  ? t("importSession.sessionPreview.assistant")
                  : item.author
                    ? authorLabel(item.author, share.owner, t)
                    : t("sharing.user");
              return (
                <View
                  key={seqStart}
                  style={
                    item.type === "user_message"
                      ? [styles.user, item.author?.kind === "guest" && styles.guest]
                      : styles.reply
                  }
                >
                  <Text style={styles.author}>{author}</Text>
                  <Text selectable style={styles.text}>
                    {item.text}
                  </Text>
                </View>
              );
            })}
            <Button variant="ghost" onPress={() => refresh((n) => n + 1)}>
              {t("sharing.refresh")}
            </Button>
          </ScrollView>
          {writable ? (
            <View style={styles.compose}>
              <Text style={styles.author}>{t("sharing.agentWrite")}</Text>
              <FormTextInput
                resetKey={reset}
                initialValue={draft}
                editable={!sending}
                multiline
                accessibilityLabel={t("composer.input.sendMessage")}
                placeholder={t("composer.placeholders.fallback")}
                onChangeText={setDraft}
              />
              {sendFailed ? <Text style={styles.text}>{t("sharing.agentSendError")}</Text> : null}
              <Button
                disabled={!client || !draft.trim() || draft.trim().startsWith("/") || sending}
                onPress={() => void send()}
              >
                {t("composer.input.send")}
              </Button>
            </View>
          ) : null}
        </AdaptiveModalSheet>
      ) : null}
    </SettingsRow>
  );
}
const styles = StyleSheet.create((theme) => ({
  history: { maxHeight: 520, flexShrink: 1 },
  compose: { gap: theme.spacing[2], paddingTop: theme.spacing[3] },
  author: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginBottom: theme.spacing[1],
  },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  user: {
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
  },
  guest: { borderLeftWidth: 3, borderLeftColor: theme.colors.accent },
  reply: { paddingVertical: theme.spacing[4] },
}));
