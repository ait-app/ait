import {
  AccountError,
  type AppStoreTransaction,
  type OnlineServiceMembership,
} from "@ait/client/internal/account-session";
import type { SubscriptionStore, StoreTransaction } from "./store";

interface BillingAccount {
  identity(): string | null;
  membership(): Promise<OnlineServiceMembership>;
  verify(transaction: AppStoreTransaction): Promise<OnlineServiceMembership>;
  verifyPlay(purchase: { purchase_token: string }): Promise<OnlineServiceMembership>;
  updated(membership: OnlineServiceMembership): void;
}

class InvalidStoreTransaction extends Error {}

function unboundPurchase(error: unknown): boolean {
  if (!(error instanceof AccountError) || error.status !== 422) return false;
  return (
    error.code === "purchase_unbound" ||
    (error.code === "invalid_request" &&
      error.message === "Purchase has no valid Ait account binding")
  );
}

/** Apple delivers at least once. Finish only after this account's server persisted the purchase. */
export class PurchaseCoordinator {
  private inFlight = new Map<string, Promise<void>>();
  constructor(
    private store: SubscriptionStore,
    private account: BillingAccount,
  ) {}

  async purchase(): Promise<"purchased" | "pending" | "cancelled"> {
    const identity = this.requireAccount();
    const membership = await this.account.membership();
    this.assertAccount(identity);
    const option = purchaseOption(membership, this.store);
    if (
      !option.available ||
      option.product_id !== this.store.productId ||
      (this.store.provider === "google_play" && option.base_plan_id !== this.store.basePlanId)
    )
      throw new Error("Purchases are unavailable for this service.");
    const result = await this.store.purchase(membership.app_account_token);
    this.assertAccount(identity);
    if (result.status === "purchased") await this.accept(result.transaction, identity);
    return result.status;
  }

  /**
   * Routine reconciliation submits undelivered proofs. A user restoring from a shared store
   * account gets an ownership error only if none of its proofs belong to this Ait account.
   */
  async synchronize(restore = false): Promise<number> {
    const identity = this.requireAccount();
    if (restore) await this.store.restore();
    this.assertAccount(identity);
    const transactions = await this.store.transactions(restore);
    this.assertAccount(identity);
    let accepted = 0;
    let mismatch: unknown = null;
    let invalid: unknown = null;
    // One at a time: the center reads each subscription's full history from a single proof.
    for (const transaction of transactions) {
      try {
        await this.accept(transaction, identity);
        accepted++;
      } catch (error) {
        this.assertAccount(identity);
        if (accountMismatch(error)) mismatch ??= error;
        else if (error instanceof InvalidStoreTransaction || unboundPurchase(error))
          invalid ??= error;
        else throw error;
      }
    }
    const membership = await this.account.membership();
    this.assertAccount(identity);
    this.account.updated(membership);
    if (restore && invalid) throw invalid;
    if (restore && !accepted && mismatch) throw mismatch;
    return accepted;
  }

  accept(transaction: StoreTransaction, identity = this.requireAccount()): Promise<void> {
    const key = `${identity}:${transaction.id}`;
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const operation = this.verifyAndFinish(transaction, identity).finally(() =>
      this.inFlight.delete(key),
    );
    this.inFlight.set(key, operation);
    return operation;
  }

  private async verifyAndFinish(transaction: StoreTransaction, identity: string): Promise<void> {
    this.assertAccount(identity);
    if (transaction.productId !== this.store.productId)
      throw new InvalidStoreTransaction("Unsupported subscription product.");
    if (transaction.store === "google_play") {
      if (
        this.store.provider !== "google_play" ||
        !transaction.purchaseToken ||
        transaction.purchaseToken.length > 4096
      )
        throw new InvalidStoreTransaction("Invalid Google Play purchase.");
      const membership = await this.account.verifyPlay({
        purchase_token: transaction.purchaseToken,
      });
      this.assertAccount(identity);
      this.account.updated(membership);
      await this.store.finish(transaction.id);
      return;
    }
    if (
      this.store.provider !== "app_store" ||
      !/^\d{1,64}$/.test(transaction.id) ||
      (transaction.environment !== "Production" && transaction.environment !== "Sandbox")
    )
      throw new InvalidStoreTransaction(
        "Unsupported purchase. Use an App Store sandbox account for testing.",
      );
    const membership = await this.account.verify({
      transaction_id: transaction.id,
      environment: transaction.environment,
    });
    this.assertAccount(identity);
    this.account.updated(membership);
    await this.store.finish(transaction.id);
  }
  private requireAccount(): string {
    const identity = this.account.identity();
    if (!identity) throw new Error("Sign in to the Ait account used for this purchase.");
    return identity;
  }
  private assertAccount(identity: string): void {
    if (this.account.identity() !== identity)
      throw new Error("The account changed. Sign in again to restore the purchase.");
  }
}

/** Older centers returned a generic conflict code for both ownership and retryable database errors. */
export function accountMismatch(error: unknown): boolean {
  return (
    error instanceof AccountError &&
    (error.code === "purchase_account_mismatch" ||
      (error.status === 409 &&
        error.code === "conflict" &&
        /(?:belongs to|bound to|linked to) another (?:Ait )?account\b/.test(error.message)))
  );
}

export function purchaseOption(
  membership: OnlineServiceMembership,
  store: Pick<SubscriptionStore, "provider">,
) {
  return (
    membership.purchase_options?.[store.provider] ?? {
      available: store.provider === "app_store" && membership.purchases_available,
      product_id: store.provider === "app_store" ? membership.product_id : "monthly",
      base_plan_id: null,
    }
  );
}
