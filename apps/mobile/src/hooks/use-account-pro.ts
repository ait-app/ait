import { useEffect, useState } from "react";
import { useAppVisible } from "@/hooks/use-app-visible";
import { loadAccountInfo, useAccountState } from "@/runtime/account-state";

/** Longest delay a timer accepts before it fires immediately. */
const MAX_TIMER_MS = 2 ** 31 - 1;
const REFRESH_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Whether the account has Pro. The service records Pro as the account's expiry: no expiry is
 * Pro with no end date, a future one is Pro until then, and a passed one is no Pro.
 */
export type AccountPro = "unknown" | "pro" | "none";

export interface ResolvedAccountPro {
  pro: AccountPro;
  /** When Pro ends, or null when nothing will change. */
  changesAt: number | null;
}

/** `undefined` means the expiry is not known yet; `null` means Pro with no end date. */
export function resolveAccountPro(
  expiresAt: string | null | undefined,
  now: number,
): ResolvedAccountPro {
  if (expiresAt === null) return { pro: "pro", changesAt: null };
  const endsAt = expiresAt === undefined ? Number.NaN : Date.parse(expiresAt);
  if (!Number.isFinite(endsAt)) return { pro: "unknown", changesAt: null };
  return endsAt > now ? { pro: "pro", changesAt: endsAt } : { pro: "none", changesAt: null };
}

/**
 * Reads the account from the service now and every 10 minutes while the app is visible and the
 * account is online. Each answer updates the account snapshot's expiry, which every view of Pro
 * reads; a failed read keeps the last known expiry.
 */
export function useAccountInfoRefresh(): void {
  const online = useAccountState((state) => state.status === "online");
  const accountKey = useAccountState((state) =>
    JSON.stringify([state.center, state.accountId, state.name]),
  );
  const visible = useAppVisible();

  useEffect(() => {
    if (!visible || !online) return;
    const refresh = () => {
      loadAccountInfo().catch(() => {
        // Keep the last known expiry; the next refresh tries again.
      });
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [visible, online, accountKey]);
}

/** Whether `expiresAt` means Pro, read again the moment Pro ends and when the app is shown. */
export function useResolvedAccountPro(expiresAt: string | null | undefined): AccountPro {
  const visible = useAppVisible();
  const [now, setNow] = useState(() => Date.now());
  const { pro, changesAt } = resolveAccountPro(expiresAt, now);

  useEffect(() => {
    if (changesAt === null) return;
    // A delay past the timer limit wakes early; Pro still holds and the timer re-arms.
    const delay = Math.min(Math.max(changesAt - Date.now(), 0), MAX_TIMER_MS);
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [changesAt, now]);

  // Returning to the app after a long sleep can skip a timer; re-read the clock when shown again.
  useEffect(() => {
    if (visible) setNow(Date.now());
  }, [visible]);

  return pro;
}

/** Whether the signed-in account has Pro, kept current from the service and the clock. */
export function useAccountPro(): AccountPro {
  useAccountInfoRefresh();
  return useResolvedAccountPro(useAccountState((state) => state.accountExpiresAt));
}
