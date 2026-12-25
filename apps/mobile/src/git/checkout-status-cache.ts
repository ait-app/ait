import type { QueryClient } from "@tanstack/react-query";
import type { CheckoutStatusResponse, CheckoutStatusUpdate } from "@ait/protocol/messages";
import equal from "fast-deep-equal/es6";
import { checkoutCacheDirectory } from "@/git/checkout-cache-directory";
import {
  checkoutCommitsQueryKey,
  checkoutPrStatusQueryKey,
  checkoutStatusQueryKey,
  invalidatePrPaneTimelineForCheckout,
} from "@/git/query-keys";
import { type CheckoutPrStatusPayload, normalizeCheckoutPrStatusPayload } from "@/git/pr-status";
import { expireWorkingDiffComparisons } from "@/git/working-diff-comparison";

export type CheckoutStatusPayload = CheckoutStatusResponse["payload"];
export type { CheckoutPrStatusPayload } from "@/git/pr-status";

export interface CheckoutStatusClient {
  getCheckoutStatus: (cwd: string) => Promise<CheckoutStatusPayload>;
}

// Checkout status enters the app through three doors: daemon pushes
// (applyCheckoutStatusUpdateFromEvent), query fetches (fetchCheckoutStatus) and re-reads of
// a cached directory (refreshCheckoutStatus). All run the dirty-state reactions, so they
// hold regardless of which screens are mounted.

export async function fetchCheckoutStatus({
  client,
  serverId,
  cwd,
}: {
  client: CheckoutStatusClient;
  serverId: string;
  cwd: string;
}): Promise<CheckoutStatusPayload> {
  const payload = await client.getCheckoutStatus(cwd);
  expireWorkingDiffComparisons({ serverId, cwd, isDirty: payload.isGit && payload.isDirty });
  return payload;
}

/**
 * Read a directory that may already have a cached status and store the answer like a push,
 * only when the read worked. A failed read reports `isGit: false` whatever the directory
 * holds, and other screens share the cached status: on failure the status, its error state
 * and any pending invalidation all stay as they were. So does anything that reached the
 * cache while the read was under way, which is newer than what the read found.
 */
export async function refreshCheckoutStatus({
  queryClient,
  client,
  serverId,
  cwd,
}: {
  queryClient: QueryClient;
  client: CheckoutStatusClient;
  serverId: string;
  cwd: string;
}): Promise<void> {
  const queryKey = checkoutStatusQueryKey(serverId, cwd);
  const before = queryClient.getQueryState(queryKey);
  const payload = await client.getCheckoutStatus(cwd).catch(() => null);
  if (!payload || payload.error) return;
  const after = queryClient.getQueryState(queryKey);
  // A push or a query fetch stored a status meanwhile, or the entry was marked for a new read.
  const overtaken =
    after?.dataUpdateCount !== before?.dataUpdateCount ||
    (after?.isInvalidated === true && before?.isInvalidated !== true);
  if (overtaken) return;
  queryClient.setQueryData(queryKey, payload);
  expireWorkingDiffComparisons({ serverId, cwd, isDirty: payload.isGit && payload.isDirty });
}

export async function ensureCheckoutStatus({
  queryClient,
  client,
  serverId,
  cwd,
}: {
  queryClient: QueryClient;
  client: CheckoutStatusClient;
  serverId: string;
  cwd: string;
}): Promise<CheckoutStatusPayload> {
  return await queryClient.fetchQuery({
    queryKey: checkoutStatusQueryKey(serverId, cwd),
    queryFn: () => fetchCheckoutStatus({ client, serverId, cwd }),
    staleTime: Infinity,
  });
}

export function applyCheckoutStatusUpdateFromEvent({
  queryClient,
  serverId,
  message,
}: {
  queryClient: QueryClient;
  serverId: string;
  message: CheckoutStatusUpdate;
}): void {
  const { payload } = message;
  const prStatus = payload.prStatus
    ? normalizeCheckoutPrStatusPayload(payload.prStatus)
    : undefined;
  const cachePayload = prStatus ? { ...payload, prStatus } : payload;
  queryClient.setQueryData(checkoutStatusQueryKey(serverId, payload.cwd), cachePayload);
  void queryClient.invalidateQueries({
    queryKey: checkoutCommitsQueryKey(serverId, payload.cwd),
  });
  // The host spells the directory as it recorded it; a comparison was chosen under the
  // spelling the screens use.
  expireWorkingDiffComparisons({
    serverId,
    cwd: checkoutCacheDirectory(payload.cwd),
    isDirty: payload.isGit && payload.isDirty,
  });

  if (!prStatus) {
    return;
  }

  const queryKey = checkoutPrStatusQueryKey(serverId, prStatus.cwd);
  const previous = queryClient.getQueryData<CheckoutPrStatusPayload>(queryKey);
  // A refresh started before this push can still resolve with the old PR.
  void queryClient.cancelQueries({ queryKey, exact: true });
  queryClient.setQueryData(queryKey, prStatus);

  // The PR activity timeline has no push channel; mark it stale when the pushed PR status
  // meaningfully changed. Active panes refetch immediately, evicted ones on next mount.
  if (hasPrStatusChanged(previous, prStatus)) {
    void invalidatePrPaneTimelineForCheckout(queryClient, { serverId, cwd: prStatus.cwd });
  }
}

// requestId changes on every emission and carries no PR state.
function prStatusWithoutVolatileFields(
  prStatus: CheckoutPrStatusPayload,
): Omit<CheckoutPrStatusPayload, "requestId"> {
  const { requestId: _requestId, ...rest } = prStatus;
  return rest;
}

function hasPrStatusChanged(
  previous: CheckoutPrStatusPayload | undefined,
  next: CheckoutPrStatusPayload,
): boolean {
  if (!previous) {
    return true;
  }
  return !equal(prStatusWithoutVolatileFields(previous), prStatusWithoutVolatileFields(next));
}
