import { setStringAsync } from "expo-clipboard";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { View, Text, Pressable } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Globe, Monitor, Smartphone, Copy, Check, RefreshCw } from "lucide-react-native";
import { ui, SectionHeading } from "./share-ui";
import { Button } from "@/components/ui/button";
import { listDevices, revokeDevice, useAccountState } from "@/runtime/account-state";

export function Devices() {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const accountId = useAccountState((state) => state.accountId);
  const [devices, setDevices] = useState<Awaited<ReturnType<typeof listDevices>>>([]);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [version, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    setDevices([]);
    setBusy(true);
    setConfirm(null);
    setCopied(null);
    void listDevices()
      .then((data) => {
        if (active) setDevices(data);
      })
      .catch(() => {
        if (active) setFailed(true);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [accountId, version]);
  async function remove(id: string) {
    if (confirm !== id) {
      setConfirm(id);
      return;
    }
    setBusy(true);
    try {
      await revokeDevice(id);
      refresh((n) => n + 1);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }
  return (
    <View>
      <View style={ui.inset}>
        <SectionHeading title={t("sharing.devices")}>
          <Pressable
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={t("sharing.refresh")}
            hitSlop={8}
            onPress={() => refresh((n) => n + 1)}
          >
            <RefreshCw size={14} color={theme.colors.foregroundMuted} />
          </Pressable>
        </SectionHeading>
        <Text style={ui.meta}>{t("sharing.deviceIntro")}</Text>
        {failed && (
          <Text accessibilityRole="alert" style={ui.danger}>
            {t("sharing.loadError")}
          </Text>
        )}
      </View>
      {[true, false].map((current) => {
        const group = devices.filter((device) => device.current === current);
        if (!group.length) return null;
        return (
          <View key={String(current)} style={ui.section}>
            <View style={ui.inset}>
              <SectionHeading title={t(current ? "sharing.current" : "sharing.otherDevices")} />
            </View>
            {group.map((device) => {
              const Icon = /web|browser/i.test(device.platform)
                ? Globe
                : /ios|android|iphone|ipad/i.test(device.platform)
                  ? Smartphone
                  : Monitor;
              const family =
                Icon === Globe
                  ? t("sharing.web")
                  : Icon === Smartphone
                    ? t("sharing.mobile")
                    : t("sharing.desktop");
              const CopyIcon = copied === device.id ? Check : Copy;
              const fingerprint = device.fingerprint?.match(/.{1,4}/g)?.join("·");
              return (
                <View key={device.id} style={ui.item}>
                  <Icon size={16} color={theme.colors.foregroundMuted} />
                  <View style={ui.fill}>
                    <Text style={ui.text}>{device.display_name}</Text>
                    <Text style={ui.meta} selectable>
                      {family} · {device.platform} ·{" "}
                      {fingerprint
                        ? t("sharing.fingerprint") + " " + fingerprint
                        : t("sharing.unverified")}
                    </Text>
                  </View>
                  {device.fingerprint && (
                    <Pressable
                      accessibilityRole="button"
                      hitSlop={8}
                      accessibilityLabel={
                        (copied === device.id
                          ? t("common.states.copied")
                          : t("sharing.copyDeviceId")) +
                        " · " +
                        device.display_name
                      }
                      onPress={() => {
                        void setStringAsync(device.id)
                          .then((ok) => {
                            if (ok) setCopied(device.id);
                            else setFailed(true);
                          })
                          .catch(() => setFailed(true));
                      }}
                    >
                      <CopyIcon
                        size={14}
                        color={
                          copied === device.id
                            ? theme.colors.accentBright
                            : theme.colors.foregroundMuted
                        }
                      />
                    </Pressable>
                  )}
                  {current ? (
                    <Text style={[ui.meta, ui.positive]}>
                      {t("common.connectionStatus.online")}
                    </Text>
                  ) : (
                    <Button
                      size="xs"
                      style={ui.action}
                      textStyle={[ui.actionText, ui.danger]}
                      disabled={busy}
                      variant="outline"
                      onPress={() => void remove(device.id)}
                    >
                      {t(confirm === device.id ? "sharing.confirm" : "sharing.revoke")}
                    </Button>
                  )}
                </View>
              );
            })}
            {!current && (
              <View style={ui.inset}>
                <Text style={[ui.meta, styles.footer]}>{t("sharing.revokeHint")}</Text>
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({ footer: { marginTop: 8 } });
