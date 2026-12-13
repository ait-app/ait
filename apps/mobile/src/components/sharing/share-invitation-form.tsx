import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import * as Clipboard from "expo-clipboard";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react-native";
import { SharePrimaryButton } from "./share-ui";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { createShareInvitation } from "@/runtime/account-state";

export function ShareInvitationForm({ center, shareId }: { center: string; shareId: string }) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const [recipient, setRecipient] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const contact = recipient.trim();
  const canSubmit = Boolean(contact && contact !== "@" && !submitting);

  const generate = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setLink(null);
    setCopied(false);
    setError(null);
    try {
      setLink(await createShareInvitation(center, shareId, contact));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("sharing.invitation.error"));
    } finally {
      setSubmitting(false);
    }
  };

  const copy = async () => {
    if (!link) return;
    setError(null);
    try {
      if (!(await Clipboard.setStringAsync(link))) throw new Error("Clipboard unavailable.");
      setCopied(true);
    } catch {
      setError(t("common.errors.unableToCopy"));
    }
  };

  return (
    <View style={styles.form}>
      <View style={styles.actions}>
        <View style={styles.recipient}>
          <FormTextInput
            size="sm"
            placeholder={t("sharing.invitation.recipient")}
            accessibilityLabel={t("sharing.invitation.recipient")}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            maxLength={320}
            editable={!submitting}
            onChangeText={(value) => {
              setRecipient(value);
              setLink(null);
              setError(null);
              setCopied(false);
            }}
            onSubmitEditing={() => void generate()}
            returnKeyType="go"
          />
        </View>
        <SharePrimaryButton
          loading={submitting}
          disabled={!canSubmit}
          onPress={() => void generate()}
        >
          {t("sharing.invitation.generate")}
        </SharePrimaryButton>
      </View>
      {link ? (
        <View style={styles.linkBox}>
          <Text selectable numberOfLines={2} style={styles.link}>
            {link}
          </Text>
          <Button
            variant="outline"
            size="xs"
            leftIcon={copied ? <Check size={12} color={theme.colors.statusSuccess} /> : Copy}
            textStyle={copied && styles.copied}
            onPress={() => void copy()}
          >
            {t(copied ? "common.states.copied" : "sharing.invitation.copyLink")}
          </Button>
        </View>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  form: { gap: theme.spacing[2] },
  recipient: { flexGrow: 1, flexBasis: 140, minWidth: 0 },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: theme.spacing[2] },
  linkBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  copied: { color: theme.colors.statusSuccess },
  link: {
    flex: 1,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: 17,
  },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
}));
