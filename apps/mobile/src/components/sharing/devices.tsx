import { setStringAsync } from "expo-clipboard";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { listDevices, revokeDevice, useAccountState } from "@/runtime/account-state";

export function Devices() {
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
    <SettingsSection
      title={t("sharing.devices")}
      trailing={
        <Button disabled={busy} variant="ghost" size="sm" onPress={() => refresh((n) => n + 1)}>
          {t("sharing.refresh")}
        </Button>
      }
    >
      <SettingsCard>
        {failed ? (
          <SettingsRow label={t("sharing.devices")} error={t("sharing.loadError")} />
        ) : null}
        {devices.map((device) => (
          <SettingsRow
            key={device.id}
            label={device.display_name}
            hint={[
              device.platform,
              device.fingerprint ?? t("sharing.unverified"),
              device.current ? t("sharing.current") : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            {device.fingerprint ? (
              <Button
                size="sm"
                variant="ghost"
                onPress={() => {
                  void setStringAsync(device.id)
                    .then((ok) => {
                      if (ok) setCopied(device.id);
                      else setFailed(true);
                    })
                    .catch(() => setFailed(true));
                }}
              >
                {copied === device.id ? t("common.states.copied") : t("sharing.copyDeviceId")}
              </Button>
            ) : null}
            {device.current ? null : (
              <Button
                size="sm"
                disabled={busy}
                variant={confirm === device.id ? "destructive" : "outline"}
                onPress={() => void remove(device.id)}
              >
                {t(confirm === device.id ? "sharing.confirm" : "sharing.revoke")}
              </Button>
            )}
          </SettingsRow>
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
