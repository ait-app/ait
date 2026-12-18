import { settingsStyles } from "@/styles/settings";
import { randomUUID } from "expo-crypto";
import { useMemo, useRef, useState } from "react";
import { FormTextInput } from "@/components/ui/form-field";
import { Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { HubShare } from "@ait/client/internal/hub";
import { duplicateNames, shouldShowAuthor } from "@/sharing/author";
import { useAccountState } from "@/runtime/account-state";
import { SharedPage, composerStyles } from "./shared-page";
import { useSharedTimeline } from "./use-shared-timeline";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { AuthorLine } from "./author-line";
import { ArrowUp, Lock } from "lucide-react-native";
import { useHostRuntimeClient } from "@/runtime/host-runtime";

// The page is intentionally independent of the workspace directory. Opening this
// timeline must never require listing a parent workspace or any sibling sessions.
export function SharedAgent({ share, onBack }: { share: HubShare; onBack: () => void }) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const centerUserId = useAccountState((state) => state.centerUserId);
  const client = useHostRuntimeClient(`shared:${share.shareId}`);
  const { page, failed, older, loadingOlder, afterSend, pending } = useSharedTimeline(
    client,
    share.resourceKey,
  );
  const running = page?.agentRunning === true;
  const history = useRef<ScrollView>(null);
  const follow = useRef(true);
  const duplicates = useMemo(
    () =>
      duplicateNames(
        page?.entries.flatMap(({ item }) =>
          item.type === "user_message" && item.author?.kind === "guest" ? [item.author] : [],
        ) ?? [],
      ),
    [page],
  );
  const writable = client?.getLastServerInfoMessage()?.shareCapabilities?.sendMessage === true;
  const [draft, setDraft] = useState("");
  const [focused, setFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const [reset, clear] = useState(0);
  const retry = useRef<{ text: string; messageId: string } | null>(null);
  const disabled =
    !client ||
    !page ||
    running ||
    pending ||
    sending ||
    !draft.trim() ||
    draft.trim().startsWith("/");
  async function send() {
    const text = draft.trim();
    if (!client || !writable || disabled) return;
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
      follow.current = true;
      afterSend();
    } catch {
      setSendFailed(true);
    } finally {
      setSending(false);
    }
  }
  return (
    <SharedPage share={share} onBack={onBack}>
      <ScrollView
        ref={history}
        style={styles.history}
        contentContainerStyle={styles.historyContent}
        keyboardShouldPersistTaps="handled"
        onScroll={({ nativeEvent: e }) => {
          follow.current =
            e.contentOffset.y + e.layoutMeasurement.height >= e.contentSize.height - 48;
        }}
        scrollEventThrottle={100}
        onContentSizeChange={() => {
          if (follow.current) history.current?.scrollToEnd?.({ animated: false });
        }}
      >
        {failed || !client ? (
          <Text accessibilityRole="alert" style={[settingsStyles.rowError, styles.errorText]}>
            {t("sharing.loadError")}
          </Text>
        ) : !page ? (
          <LoadingSpinner size="small" color={theme.colors.foregroundMuted} />
        ) : null}
        {page?.hasOlder ? (
          <Button
            loading={loadingOlder}
            onPress={() => {
              follow.current = false;
              void older();
            }}
            variant="ghost"
            size="sm"
          >
            {t("importSession.sessionPreview.loadOlder")}
          </Button>
        ) : null}
        {page?.entries.map(({ item, seqStart }) => {
          if (item.type !== "user_message" && item.type !== "assistant_message") return null;
          if (item.type === "assistant_message")
            return (
              <View key={seqStart} style={styles.replyBlock}>
                <Text selectable style={styles.text}>
                  {item.text}
                </Text>
              </View>
            );
          return (
            <View key={seqStart} style={styles.message}>
              <View style={[styles.user, item.author?.kind === "guest" && styles.guest]}>
                <Text selectable style={styles.text}>
                  {item.text}
                </Text>
              </View>
              {shouldShowAuthor(item.author, true, centerUserId) && (
                <AuthorLine
                  author={item.author}
                  owner={share.owner}
                  ownerHost={share.hostName}
                  duplicates={duplicates}
                />
              )}
            </View>
          );
        })}
      </ScrollView>
      {writable ? (
        <View style={styles.compose}>
          {running && <Text style={styles.author}>{t("sharing.agentBusy")}</Text>}
          <View
            style={[
              composerStyles.compose,
              settingsStyles.panel,
              focused && composerStyles.composeFocused,
            ]}
          >
            <FormTextInput
              size="sm"
              style={composerStyles.input}
              resetKey={reset}
              initialValue={draft}
              editable={!sending}
              multiline
              accessibilityLabel={t("composer.input.sendMessage")}
              placeholder={t("sharing.agentPrompt")}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onChangeText={setDraft}
            />
            {sendFailed ? (
              <Text accessibilityRole="alert" style={[settingsStyles.rowError, styles.errorText]}>
                {t("sharing.agentSendError")}
              </Text>
            ) : null}
            <View style={settingsStyles.sectionHeader}>
              <View style={styles.fill} />
              <Pressable
                disabled={disabled}
                accessibilityRole="button"
                accessibilityLabel={t("composer.input.send")}
                style={({ pressed }) => [
                  composerStyles.send,
                  disabled && composerStyles.sendDisabled,
                  !disabled && pressed && styles.pressed,
                ]}
                onPress={() => void send()}
              >
                <ArrowUp
                  size={17}
                  color={disabled ? theme.colors.foregroundMuted : theme.colors.accentForeground}
                />
              </Pressable>
            </View>
          </View>
        </View>
      ) : (
        <View style={[settingsStyles.sectionHeader, settingsStyles.panel, styles.locked]}>
          <Lock size={16} color={theme.colors.foregroundMuted} />
          <View style={styles.fill}>
            <Text style={settingsStyles.sectionHeaderTitle}>{t("sharing.permission.viewer")}</Text>
            <Text style={settingsStyles.rowHint}>{t("sharing.agentOnly")}</Text>
          </View>
        </View>
      )}
    </SharedPage>
  );
}
const styles = StyleSheet.create((theme) => ({
  errorText: { fontSize: theme.fontSize.sm, lineHeight: 19 },
  message: { alignItems: "flex-end", marginTop: 12, marginBottom: 6 },
  locked: {
    gap: theme.spacing[3],
    margin: theme.spacing[4],
    padding: 14,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: theme.colors.foregroundExtraMuted,
  },
  history: { flex: 1 },
  historyContent: { padding: theme.spacing[4] },
  compose: { gap: theme.spacing[2], padding: theme.spacing[4] },
  author: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  text: { color: theme.colors.foreground, fontSize: 15, lineHeight: 22 },
  user: {
    maxWidth: "90%",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    borderRadius: theme.borderRadius["2xl"],
    borderTopRightRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface3,
  },
  guest: {
    backgroundColor: theme.colors.linkChip,
    borderColor: theme.colors.linkChip,
    borderWidth: 1,
  },
  replyBlock: { marginTop: 14, marginBottom: 18 },
  fill: { flex: 1, minWidth: 0 },
  pressed: { opacity: 0.8 },
}));
