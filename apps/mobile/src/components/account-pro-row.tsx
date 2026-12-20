import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { useAccountInfoRefresh, useResolvedAccountPro } from "@/hooks/use-account-pro";
import { useAccountState } from "@/runtime/account-state";
import { SettingsRow } from "./settings";
import { Button } from "./ui/button";
import { StatusBadge } from "./ui/status-badge";

/**
 * The account's Pro row: when Pro ends, or a way to get it. A Pro that has ended reads the same
 * as one never activated.
 */
export function AccountProRow({
  expiresAt,
  testID,
}: {
  /** `undefined` while the expiry is not known yet; `null` for Pro with no end date. */
  expiresAt: string | null | undefined;
  testID?: string;
}) {
  const { t, i18n } = useTranslation();
  const label = t("onlineService.pro");
  const pro = useResolvedAccountPro(expiresAt);

  if (pro === "unknown") {
    return (
      <SettingsRow label={label} testID={testID}>
        <Text style={styles.value}>—</Text>
      </SettingsRow>
    );
  }
  if (pro === "pro") {
    return (
      <SettingsRow
        label={label}
        labelAccessory={<StatusBadge label={t("onlineService.proActive")} variant="success" />}
        hint={
          expiresAt
            ? t("onlineService.proUntil", {
                date: new Date(expiresAt).toLocaleString(i18n.language),
              })
            : t("onlineService.proPermanent")
        }
        testID={testID}
      />
    );
  }
  return (
    <SettingsRow label={label} hint={t("onlineService.proUpsell")} testID={testID}>
      {/* Activating Pro is not open yet: the button is in place, and pressing it does nothing. */}
      <Button variant="default" size="sm" testID="account-activate-pro">
        {t("onlineService.activatePro")}
      </Button>
    </SettingsRow>
  );
}

/** The signed-in account's Pro row, kept current from the service while it is shown. */
export function CurrentAccountProRow({ testID }: { testID?: string }) {
  useAccountInfoRefresh();
  return (
    <AccountProRow expiresAt={useAccountState((state) => state.accountExpiresAt)} testID={testID} />
  );
}

const styles = StyleSheet.create((theme) => ({
  value: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
}));
