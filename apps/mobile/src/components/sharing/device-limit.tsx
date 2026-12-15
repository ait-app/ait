import { VisitorName } from "./visitor-name";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { ShareSetting } from "@ait/protocol/messages";
import { ChevronDown, ChevronRight, Circle, CircleDot, Ellipsis } from "lucide-react-native";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { SettingsCard } from "@/components/settings";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";
import { useSoleShareRecipient } from "@/sharing/share-lists";
import type { SeenDevice } from "@/sharing/share-devices";
import { SharePrimaryButton } from "./share-ui";

const UUID_PATTERN = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;

interface DeviceLimitProps {
  setting: ShareSetting;
  devices?: SeenDevice[];
  disabled: boolean;
  onChange: (id: string | null, recipient?: string) => void;
}

export function DeviceLimit(
  props: DeviceLimitProps & { serverId: string; verifiedClients: boolean },
) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const [openFor, setOpenFor] = useState<string | null>(null);
  const recipient = useSoleShareRecipient(props.serverId, props.setting);
  if (!recipient && !props.setting.requiredDeviceId) {
    return <View style={styles.trigger} pointerEvents="none" accessible={false} aria-hidden />;
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          accessibilityRole="button"
          disabled={props.disabled}
          accessibilityLabel={t("sharing.moreActions", {
            name: props.setting.displayName || t("sharing.title"),
          })}
          style={styles.trigger}
          hitSlop={5}
        >
          <Ellipsis size={16} color={theme.colors.foregroundMuted} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {recipient && (
            <DropdownMenuItem
              disabled={!props.verifiedClients}
              onSelect={() => {
                if (props.verifiedClients) setOpenFor(recipient);
              }}
            >
              {props.verifiedClients
                ? t("sharing.limitDevice")
                : t("sharing.deviceLimitUnsupported")}
            </DropdownMenuItem>
          )}
          {(!recipient || !props.verifiedClients) && props.setting.requiredDeviceId && (
            <DropdownMenuItem onSelect={() => props.onChange(null)}>
              {t("sharing.clearDeviceLimit")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {recipient && props.verifiedClients && openFor === recipient && (
        <DevicePicker
          {...props}
          recipient={recipient}
          onChange={(id) => props.onChange(id, recipient)}
          onClose={() => setOpenFor(null)}
        />
      )}
    </>
  );
}

export function DevicePicker({
  setting,
  devices: seen = [],
  recipient,
  disabled,
  onChange,
  onClose,
}: DeviceLimitProps & { recipient: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { theme } = useUnistyles();
  const devices = seen.filter(
    (device) => device.userId === recipient && device.shareId === setting.shareId,
  );
  const current = setting.requiredDeviceId ?? null;
  const [selected, select] = useState<string | null>(current);
  const [manual, setManual] = useState(false);
  const [input, setInput] = useState("");
  const id = manual ? input.trim().toLowerCase() : selected;
  const valid = !manual || (id !== null && UUID_PATTERN.test(id));
  const Toggle = manual ? ChevronDown : ChevronRight;
  function option(value: string | null, label: string, detail?: string, visitor?: string) {
    const checked = !manual && selected === value;
    const Radio = checked ? CircleDot : Circle;
    return (
      <VisitorName
        key={value ?? "all"}
        name={visitor ?? label}
        userId={visitor ? recipient : undefined}
        asChild
      >
        <Pressable
          accessibilityRole="radio"
          aria-checked={checked}
          accessibilityLabel={[label, detail].filter(Boolean).join(" · ")}
          style={settingsStyles.row}
          onPress={() => {
            select(value);
            setManual(false);
          }}
        >
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>{label}</Text>
            {detail && <Text style={settingsStyles.rowHint}>{detail}</Text>}
          </View>
          <Radio
            size={16}
            color={checked ? theme.colors.foreground : theme.colors.foregroundMuted}
          />
        </Pressable>
      </VisitorName>
    );
  }
  return (
    <AdaptiveModalSheet
      visible
      onClose={onClose}
      header={{ title: t("sharing.limitDevice") }}
      desktopMaxWidth={440}
      contentStyle={styles.sheet}
    >
      <ScrollView
        style={styles.options}
        contentContainerStyle={styles.pad}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={settingsStyles.rowHint}>
          {t(devices.length ? "sharing.deviceLimitHint" : "sharing.deviceLimitEmpty")}
        </Text>
        <SettingsCard>
          {option(null, t("sharing.anyDevice"))}
          {current && !devices.some((device) => device.deviceId === current)
            ? option(current, t("sharing.specificDevice"))
            : null}
          {devices.map((device) => {
            const visitor = device.displayName?.trim() || t("sharing.guest");
            return option(
              device.deviceId,
              [visitor, device.deviceName || t("sharing.unnamedDevice")].join(" · "),
              new Date(device.lastSeenAt).toLocaleString(i18n.resolvedLanguage, {
                month: "short",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              }),
              visitor,
            );
          })}
        </SettingsCard>
        <Pressable
          accessibilityRole="button"
          aria-expanded={manual}
          onPress={() => setManual(!manual)}
          style={styles.manual}
        >
          <Toggle size={14} color={theme.colors.foregroundMuted} />
          <Text style={settingsStyles.sectionHeaderLinkText}>{t("sharing.manualEntry")}</Text>
        </Pressable>
        {manual && (
          <Field
            label={t("sharing.device")}
            hint={t("sharing.limitHint")}
            error={id && !valid ? t("sharing.invalidDevice") : null}
          >
            <FormTextInput
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel={t("sharing.device")}
              initialValue={input}
              onChangeText={setInput}
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
            />
          </Field>
        )}
      </ScrollView>
      <View style={styles.footer}>
        <Button size="sm" variant="ghost" onPress={onClose}>
          {t("common.actions.cancel")}
        </Button>
        <SharePrimaryButton
          disabled={disabled || !valid || id === current}
          onPress={() => {
            onChange(id);
            onClose();
          }}
        >
          {t("common.actions.save")}
        </SharePrimaryButton>
      </View>
    </AdaptiveModalSheet>
  );
}
const styles = StyleSheet.create((theme) => ({
  trigger: {
    padding: theme.spacing[1],
    alignItems: "center",
    justifyContent: "center",
    minWidth: 28,
    minHeight: 28,
  },
  sheet: { paddingTop: theme.spacing[2], paddingBottom: theme.spacing[4], paddingHorizontal: 0 },
  pad: { paddingHorizontal: theme.spacing[4] },
  options: { flexShrink: 1 },
  manual: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[3],
  },
  footer: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[2],
  },
}));
