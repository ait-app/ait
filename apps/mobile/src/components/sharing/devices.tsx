import { SettingsSection, SettingsRow, SettingsCard } from "@/components/settings";
import { StatusBadge } from "@/components/ui/status-badge";
import { settingsStyles } from "@/styles/settings";
import { setStringAsync } from "expo-clipboard";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { View, Text, Pressable } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Globe, Monitor, Smartphone, Copy, Check, RefreshCw } from "lucide-react-native";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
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
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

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

  function handleCopy(id: string) {
    void setStringAsync(id)
      .then((ok) => {
        if (ok) {
          setCopied(id);
          if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
          copyTimerRef.current = setTimeout(() => {
            setCopied((current) => (current === id ? null : current));
          }, 2000);
        } else {
          setFailed(true);
        }
      })
      .catch(() => setFailed(true));
  }

  return (
    <>
      <SettingsSection
        title={t("sharing.devices")}
        description={t("sharing.deviceIntro")}
        trailing={
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            accessibilityLabel={t("sharing.refresh")}
            onPress={() => refresh((n) => n + 1)}
            leftIcon={RefreshCw}
          />
        }
      >
        {failed && (
          <Text accessibilityRole="alert" style={settingsStyles.rowError}>
            {t("sharing.loadError")}
          </Text>
        )}
        {busy && !devices.length && (
          <LoadingSpinner size="small" color={theme.colors.foregroundMuted} />
        )}
      </SettingsSection>
      {[true, false].map((current) => {
        const group = devices.filter((device) => device.current === current);
        if (!group.length) return null;
        return (
          <SettingsSection
            key={String(current)}
            title={t(current ? "sharing.current" : "sharing.otherDevices")}
          >
            <SettingsCard>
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
                const isCopied = copied === device.id;
                const isConfirming = confirm === device.id;
                const CopyIcon = isCopied ? Check : Copy;
                const fingerprint = device.fingerprint?.match(/.{1,4}/g)?.join("·");

                const copyLabel =
                  (isCopied ? t("common.states.copied") : t("sharing.copyDeviceId")) +
                  " · " +
                  device.display_name;
                return (
                  <View key={device.id} style={styles.line}>
                    <Icon size={16} color={theme.colors.foregroundMuted} />
                    <View style={styles.fill}>
                      <SettingsRow
                        label={device.display_name || t("sharing.unnamedDevice")}
                        hint={
                          <View style={styles.fingerprint}>
                            <Text style={[settingsStyles.rowHint, styles.fingerprintText]}>
                              {family} · {device.platform} ·{" "}
                              {fingerprint
                                ? t("sharing.fingerprint") + " " + fingerprint
                                : t("sharing.unverified")}
                            </Text>
                            {fingerprint && (
                              <Pressable
                                accessibilityRole="button"
                                hitSlop={6}
                                accessibilityLabel={copyLabel}
                                style={styles.copy}
                                onPress={() => handleCopy(device.id)}
                              >
                                <CopyIcon
                                  size={14}
                                  color={
                                    isCopied
                                      ? theme.colors.statusSuccess
                                      : theme.colors.foregroundMuted
                                  }
                                />
                              </Pressable>
                            )}
                          </View>
                        }
                      >
                        {current ? (
                          <StatusBadge
                            variant="success"
                            label={t("common.connectionStatus.online")}
                          />
                        ) : (
                          <View style={styles.actions}>
                            {isConfirming && (
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={busy}
                                onPress={() => setConfirm(null)}
                              >
                                {t("common.actions.cancel")}
                              </Button>
                            )}
                            <Button
                              size="xs"
                              variant={isConfirming ? "destructive" : "outline"}
                              textStyle={!isConfirming && settingsStyles.rowError}
                              disabled={busy}
                              onPress={() => void remove(device.id)}
                            >
                              {t(isConfirming ? "sharing.confirm" : "sharing.revoke")}
                            </Button>
                          </View>
                        )}
                      </SettingsRow>
                    </View>
                  </View>
                );
              })}
            </SettingsCard>
            {!current && <Text style={settingsStyles.rowHint}>{t("sharing.revokeHint")}</Text>}
          </SettingsSection>
        );
      })}
    </>
  );
}
const styles = StyleSheet.create((theme) => ({
  line: { flexDirection: "row", alignItems: "center", paddingStart: theme.spacing[3] },
  fill: { flex: 1, minWidth: 0 },
  fingerprint: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  fingerprintText: { flexShrink: 1 },
  copy: { padding: theme.spacing[1], marginTop: theme.spacing[1] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
}));
