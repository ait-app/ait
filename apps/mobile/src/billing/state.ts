import { create } from "zustand";
import {
  AccountError,
  DEFAULT_ACCOUNT_CENTER,
  sameAccountService,
  type OnlineServiceMembership,
} from "@ait/client/internal/account-session";
import {
  accountCommand,
  loadOnlineServiceMembership,
  useAccountState,
  verifyAppStoreTransaction,
  verifyGooglePlayPurchase,
} from "@/runtime/account-state";
import { subscriptionStore } from "./store";
import { accountMismatch, PurchaseCoordinator } from "./coordinator";

interface BillingState {
  membership: OnlineServiceMembership | null;
  price: string | null;
  busy: boolean;
  error: string | null;
  message: "pending" | "restored" | "nothingToRestore" | null;
  /** The center has no billing endpoint (self-hosted or not yet upgraded); polling stops. */
  unsupported: boolean;
}
export const useBillingState = create<BillingState>(() => ({
  membership: null,
  price: null,
  busy: false,
  error: null,
  message: null,
  unsupported: false,
}));

/** Store purchases are offered only on the account authority selected by this build. */
export function supportsStorePurchases(): boolean {
  const center =
    process.env.EXPO_PUBLIC_BILLING_CENTER ??
    process.env.EXPO_PUBLIC_APP_STORE_CENTER ??
    DEFAULT_ACCOUNT_CENTER;
  if (!subscriptionStore || !center.trim()) return false;
  try {
    return sameAccountService(useAccountState.getState().center, center);
  } catch {
    // A malformed build-time authority must never enable checkout.
    return false;
  }
}
export function billingIdentity(): string | null {
  const account = useAccountState.getState();
  return account.status !== "logged_out" && account.accountId
    ? JSON.stringify([account.center, account.accountId])
    : null;
}
const coordinator = subscriptionStore
  ? new PurchaseCoordinator(subscriptionStore, {
      identity: billingIdentity,
      membership: loadOnlineServiceMembership,
      verify: verifyAppStoreTransaction,
      verifyPlay: verifyGooglePlayPurchase,
      updated: (membership) => {
        const reconnect =
          membership.can_connect && !useBillingState.getState().membership?.can_connect;
        ++membershipRevision;
        useBillingState.setState({
          membership,
          error: null,
          message:
            membership.status === "active" || membership.status === "grace_period"
              ? null
              : useBillingState.getState().message,
        });
        if (reconnect) void accountCommand("account_refresh").catch(() => undefined);
      },
    })
  : null;

let epoch = 0;
let membershipRevision = 0;
export function resetBillingState(): void {
  ++epoch;
  ++membershipRevision;
  useBillingState.setState({
    membership: null,
    price: null,
    busy: false,
    error: null,
    message: null,
    unsupported: false,
  });
}

/** Lifecycle refreshes pass `background`; only a user's own refresh reports failures. */
export async function refreshMembership({ background = false } = {}): Promise<void> {
  const revision = membershipRevision;
  const identity = billingIdentity();
  const generation = epoch;
  if (!identity || useBillingState.getState().unsupported) return;
  const current = () =>
    generation === epoch && revision === membershipRevision && billingIdentity() === identity;
  try {
    const [membership, product] = await Promise.all([
      loadOnlineServiceMembership(),
      supportsStorePurchases() ? subscriptionStore!.product().catch(() => null) : null,
    ]);
    if (current()) {
      useBillingState.setState((state) => ({
        membership,
        price: product?.displayPrice ?? null,
        error: null,
        // A declined Ask to Buy request produces no transaction. A manual refresh dismisses its notice.
        message: !background && state.message === "pending" ? null : state.message,
      }));
    }
  } catch (error) {
    if (!current()) return;
    if (error instanceof AccountError && error.status === 404)
      useBillingState.setState({ unsupported: true, membership: null, error: null });
    else if (!background) useBillingState.setState({ error: message(error) });
  }
}

export async function purchaseMembership(): Promise<void> {
  await perform(async () => {
    if (!supportsStorePurchases() || !coordinator)
      throw new Error("Purchases are unavailable for this service.");
    const revision = membershipRevision;
    const result = await coordinator.purchase();
    if (result === "pending" && revision === membershipRevision)
      useBillingState.setState({ message: "pending" });
  });
}
export async function restoreMembership(): Promise<void> {
  await perform(async () => {
    if (!supportsStorePurchases() || !coordinator)
      throw new Error("Purchases are unavailable for this service.");
    const count = await coordinator.synchronize(true);
    useBillingState.setState({ message: count ? "restored" : "nothingToRestore" });
  });
}
async function perform(work: () => Promise<void>): Promise<void> {
  if (useBillingState.getState().busy) return;
  const generation = epoch;
  useBillingState.setState({ busy: true, error: null, message: null });
  try {
    await work();
  } catch (error) {
    if (generation === epoch) useBillingState.setState({ error: message(error) });
  } finally {
    if (generation === epoch) useBillingState.setState({ busy: false });
  }
}
/** Foreground reconciliation is passive: failures stay silent; unfinished proofs retry later. */
export async function reconcilePurchases(): Promise<void> {
  if (
    !supportsStorePurchases() ||
    !coordinator ||
    !billingIdentity() ||
    useBillingState.getState().unsupported
  )
    return;
  await coordinator.synchronize().catch(() => undefined);
}
export function observePurchases(): () => void {
  return (
    subscriptionStore?.subscribe((transaction) => {
      if (!supportsStorePurchases() || !coordinator || !billingIdentity()) return;
      const generation = epoch;
      void coordinator.accept(transaction).catch((error) => {
        // A proof bound to another Ait account stays unfinished for that account to restore.
        if (generation === epoch && !accountMismatch(error))
          useBillingState.setState({ error: message(error) });
      });
    }) ?? (() => undefined)
  );
}
function message(error: unknown): string {
  return error instanceof Error ? error.message : "Purchase verification failed. Try again.";
}
