import { beforeEach, expect, it, vi } from "vitest";
import {
  observePurchases,
  purchaseMembership,
  reconcilePurchases,
  refreshMembership,
  resetBillingState,
  restoreMembership,
  useBillingState,
} from "./state";
import { AccountError, type OnlineServiceMembership } from "@ait/client/internal/account-session";
import type { StoreTransaction } from "./store";
const mocks = vi.hoisted(() => ({
  account: { accountId: "account-a", status: "online", center: "https://aitapp.cn/api" },
  membership: vi.fn(),
  verify: vi.fn(),
  verifyPlay: vi.fn(),
  refresh: vi.fn(),
  store: {
    provider: "app_store",
    productId: "monthly",
    product: vi.fn(),
    purchase: vi.fn(),
    transactions: vi.fn(),
    restore: vi.fn(),
    finish: vi.fn(),
    subscribe: vi.fn(),
  },
}));
vi.mock("@/runtime/account-state", () => ({
  useAccountState: { getState: () => mocks.account },
  loadOnlineServiceMembership: mocks.membership,
  verifyAppStoreTransaction: mocks.verify,
  verifyGooglePlayPurchase: mocks.verifyPlay,
  accountCommand: mocks.refresh,
}));
vi.mock("./store", () => ({ subscriptionStore: mocks.store }));
const inactive: OnlineServiceMembership = {
  required: true,
  purchases_available: true,
  app_account_token: "018f20b0-fbcc-7000-8000-000000000001",
  product_id: "monthly",
  can_connect: false,
  status: "inactive",
  expires_at: null,
};
const active: OnlineServiceMembership = {
  ...inactive,
  can_connect: true,
  status: "active",
  expires_at: "2030-01-01T00:00:00Z",
};
const transaction = { id: "20000001", productId: "monthly", environment: "Sandbox" };
beforeEach(() => {
  vi.clearAllMocks();
  resetBillingState();
  mocks.account.accountId = "account-a";
  mocks.account.center = "https://aitapp.cn/api";
  mocks.membership.mockResolvedValue(inactive);
  mocks.verify.mockResolvedValue(active);
  mocks.store.product.mockResolvedValue({ id: "monthly", displayPrice: "$4.99" });
  mocks.store.purchase.mockResolvedValue({ status: "purchased", transaction });
  mocks.store.finish.mockResolvedValue(undefined);
  mocks.store.transactions.mockResolvedValue([]);
  mocks.refresh.mockResolvedValue(undefined);
});
it("keeps a verified purchase when an older membership refresh arrives late", async () => {
  let finish!: (membership: OnlineServiceMembership) => void;
  mocks.membership.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const refresh = refreshMembership();
  await purchaseMembership();
  expect(useBillingState.getState().membership?.status).toBe("active");
  finish(inactive);
  await refresh;
  expect(useBillingState.getState().membership?.status).toBe("active");
  expect(mocks.refresh).toHaveBeenCalledWith("account_refresh");
});
it("discards membership from a previous account and offers no purchase on an untrusted center", async () => {
  let finish!: (membership: OnlineServiceMembership) => void;
  mocks.membership.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const refresh = refreshMembership();
  mocks.account.accountId = "account-b";
  resetBillingState();
  finish(active);
  await refresh;
  expect(useBillingState.getState().membership).toBeNull();
  mocks.account.center = "https://custom.test/api";
  await purchaseMembership();
  expect(mocks.store.purchase).not.toHaveBeenCalled();
  expect(useBillingState.getState().error).toContain("unavailable");
});
it("purchases, restores and reconciles across both official entry points", async () => {
  mocks.account.center = "https://hub.ait-app.com/api";
  await purchaseMembership();
  expect(mocks.store.purchase).toHaveBeenCalledWith(inactive.app_account_token);
  await restoreMembership();
  expect(mocks.store.transactions).toHaveBeenCalledWith(true);
  await reconcilePurchases();
  expect(mocks.store.transactions).toHaveBeenCalledWith(false);
});
it("keeps a custom billing build scoped to its selected service", async () => {
  vi.stubEnv("EXPO_PUBLIC_BILLING_CENTER", "https://billing.test/api/");
  try {
    await purchaseMembership();
    expect(mocks.store.purchase).not.toHaveBeenCalled();
    mocks.account.center = "https://billing.test/api";
    await purchaseMembership();
    expect(mocks.store.purchase).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllEnvs();
  }
});
it("lets a user dismiss an Ask to Buy notice on refresh when no approval arrives", async () => {
  mocks.store.purchase.mockResolvedValueOnce({ status: "pending" });
  await purchaseMembership();
  await reconcilePurchases();
  await refreshMembership();
  expect(useBillingState.getState().message).toBeNull();
  expect(mocks.verify).not.toHaveBeenCalled();
});
it("delivers a deferred approval outside the purchase screen and clears its pending notice", async () => {
  let receive!: (transaction: StoreTransaction) => void;
  const remove = vi.fn();
  mocks.store.subscribe.mockImplementationOnce((listener) => {
    receive = listener;
    return remove;
  });
  const stop = observePurchases();
  mocks.store.purchase.mockResolvedValueOnce({ status: "pending" });
  await purchaseMembership();
  expect(useBillingState.getState().message).toBe("pending");
  receive(transaction);
  await vi.waitFor(() => expect(mocks.store.finish).toHaveBeenCalledWith(transaction.id));
  expect(useBillingState.getState().membership?.can_connect).toBe(true);
  expect(useBillingState.getState().message).toBeNull();
  stop();
  expect(remove).toHaveBeenCalledOnce();
});

it("shows pending approval when the other store already provides active membership", async () => {
  const otherStore: OnlineServiceMembership = {
    ...active,
    subscriptions: [
      {
        store: "google_play",
        status: "active",
        auto_renewing: true,
        expires_at: "2030-01-01T00:00:00Z",
      },
    ],
  };
  mocks.membership.mockResolvedValue(otherStore);
  await refreshMembership();
  mocks.store.purchase.mockResolvedValueOnce({ status: "pending" });
  await purchaseMembership();
  expect(useBillingState.getState().message).toBe("pending");
  expect(useBillingState.getState().membership?.can_connect).toBe(true);
});

const mismatch = () =>
  new AccountError("Restore with the original account.", 409, "purchase_account_mismatch");

it("keeps background failures off the card and reports a user's refresh", async () => {
  mocks.membership.mockRejectedValue(new Error("offline"));
  await refreshMembership({ background: true });
  expect(useBillingState.getState().error).toBeNull();
  mocks.store.transactions.mockRejectedValue(new Error("store offline"));
  await reconcilePurchases();
  expect(useBillingState.getState().error).toBeNull();
  await refreshMembership();
  expect(useBillingState.getState().error).toBe("offline");
});

it("treats a center without the billing endpoint as unsupported and stops asking", async () => {
  mocks.membership.mockRejectedValue(new AccountError("Not found", 404, "not_found"));
  await refreshMembership({ background: true });
  expect(useBillingState.getState()).toMatchObject({
    unsupported: true,
    membership: null,
    error: null,
  });
  await refreshMembership({ background: true });
  await reconcilePurchases();
  expect(mocks.membership).toHaveBeenCalledOnce();
  expect(mocks.store.transactions).not.toHaveBeenCalled();
  mocks.account.accountId = "account-b";
  resetBillingState();
  mocks.membership.mockResolvedValue(inactive);
  await refreshMembership({ background: true });
  expect(useBillingState.getState().membership).toEqual(inactive);
});

it("skips another account's proofs silently in passive paths but reports them on restore", async () => {
  let receive!: (transaction: StoreTransaction) => void;
  mocks.store.subscribe.mockImplementationOnce((listener) => {
    receive = listener;
    return () => undefined;
  });
  const stop = observePurchases();
  mocks.verify.mockRejectedValue(mismatch());
  mocks.store.transactions.mockResolvedValue([transaction]);
  await reconcilePurchases();
  expect(mocks.membership).toHaveBeenCalledOnce();
  expect(useBillingState.getState()).toMatchObject({ membership: inactive, error: null });
  const errors: Array<string | null> = [];
  const unsubscribe = useBillingState.subscribe((state) => errors.push(state.error));
  receive(transaction);
  mocks.verify.mockRejectedValueOnce(new Error("offline"));
  receive({ ...transaction, id: "20000002" });
  await vi.waitFor(() => expect(useBillingState.getState().error).toBe("offline"));
  expect(errors).not.toContain("Restore with the original account.");
  unsubscribe();
  await restoreMembership();
  expect(useBillingState.getState().error).toContain("original account");
  expect(mocks.store.finish).not.toHaveBeenCalled();
  stop();
});
