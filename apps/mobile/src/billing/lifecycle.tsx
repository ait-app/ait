import { useEffect } from "react";
import { useAppVisible } from "@/hooks/use-app-visible";
import { useAccountState } from "@/runtime/account-state";
import {
  observePurchases,
  reconcilePurchases,
  refreshMembership,
  resetBillingState,
  useBillingState,
} from "./state";

/** One observer handles pending purchases even when the purchase screen is closed. */
export function OnlineServiceBillingLifecycle() {
  const account = useAccountState();
  const identity =
    account.status !== "logged_out" && account.accountId
      ? JSON.stringify([account.center, account.accountId])
      : null;
  const visible = useAppVisible();
  useEffect(() => observePurchases(), []);
  useEffect(() => {
    resetBillingState();
  }, [identity]);
  useEffect(() => {
    if (!identity || !visible) return;
    let disposed = false;
    // Background work never reports on the card; a center without billing stops it for this account.
    const refresh = async () => {
      await refreshMembership({ background: true });
      if (!disposed) await reconcilePurchases();
    };
    void refresh();
    const timer = setInterval(() => {
      if (useBillingState.getState().unsupported) clearInterval(timer);
      else void refreshMembership({ background: true });
    }, 60_000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [identity, visible]);
  return null;
}
