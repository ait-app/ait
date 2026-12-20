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

/** `undefined` means the expiry is not known yet; `null` means the account does not expire. */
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
 * Whether the signed-in account has Pro, kept current as time passes.
 *
 * The account snapshot only records the expiry seen at sign-in, so Pro activated since then is
 * read from the service while the app is visible; the snapshot covers the time before the first
 * answer and any failed read.
 */
export function useAccountPro(): AccountPro {
  const online = useAccountState((state) => state.status === "online");
  const accountKey = useAccountState((state) =>
    JSON.stringify([state.center, state.accountId, state.name]),
  );
  const snapshotExpiresAt = useAccountState((state) => state.accountExpiresAt);
  const visible = useAppVisible();
  const [loaded, setLoaded] = useState<{ key: string; expiresAt: string | null } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!visible || !online) return;
    let disposed = false;
    const refresh = async () => {
      try {
        const info = await loadAccountInfo();
        if (!disposed) setLoaded({ key: accountKey, expiresAt: info.expiresAt });
      } catch {
        // Keep the last known expiry; the next refresh tries again.
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [visible, online, accountKey]);

  const expiresAt = loaded?.key === accountKey ? loaded.expiresAt : snapshotExpiresAt;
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
