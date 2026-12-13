import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { ShareSetting } from "@ait/protocol/messages";
import { MonitorSmartphone } from "lucide-react-native";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";

export function DeviceLimit({
  setting,
  disabled,
  onChange,
}: {
  setting: ShareSetting;
  disabled: boolean;
  onChange: (id: string | null) => void;
}) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const current = setting.requiredDeviceId;
  const id = input.trim().toLowerCase();
  const valid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(id);
  function save(value: string | null) {
    setOpen(false);
    onChange(value);
  }
  return (
    <>
      <Pressable
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={
          current
            ? t("sharing.limitDevice") + " · " + current.slice(0, 8)
            : t("sharing.limitDevice")
        }
        hitSlop={6}
        onPress={() => {
          setInput(current ?? "");
          setOpen(true);
        }}
      >
        <MonitorSmartphone
          size={15}
          color={current ? theme.colors.accentBright : theme.colors.foregroundMuted}
        />
      </Pressable>
      {open ? (
        <AdaptiveModalSheet
          visible
          onClose={() => setOpen(false)}
          header={{ title: t("sharing.limitDevice") }}
          desktopMaxWidth={460}
        >
          <View style={styles.content}>
            <Text style={styles.hint}>{t("sharing.limitHint")}</Text>
            <FormTextInput
              accessibilityLabel={t("sharing.device")}
              initialValue={input}
              placeholder="UUID"
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={setInput}
            />
            <Button disabled={disabled || !valid || current === id} onPress={() => save(id)}>
              {t("common.actions.save")}
            </Button>
            {current ? (
              <Button disabled={disabled} variant="outline" onPress={() => save(null)}>
                {t("sharing.clearLimit")}
              </Button>
            ) : null}
            <Button variant="ghost" onPress={() => setOpen(false)}>
              {t("common.actions.cancel")}
            </Button>
          </View>
        </AdaptiveModalSheet>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { padding: theme.spacing[4], gap: theme.spacing[3] },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
