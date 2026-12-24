import { useCallback, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { checkoutStatusQueryKey } from "@/git/query-keys";
import {
  fetchCheckoutStatus,
  refreshCheckoutStatus,
  type CheckoutStatusPayload,
} from "./checkout-status-cache";

export type { CheckoutStatusPayload } from "./checkout-status-cache";

interface UseCheckoutStatusQueryOptions {
  serverId: string;
  cwd: string;
  /**
   * Read the status again each time this hook starts watching a directory that already has a
   * cached one, showing the cached status meanwhile. For directories the daemon may not push
   * updates for, such as a project root that no open workspace uses.
   */
  refreshOnWatch?: boolean;
}

export function useCheckoutStatusQuery({
  serverId,
  cwd,
  refreshOnWatch = false,
}: UseCheckoutStatusQueryOptions) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const queryClient = useQueryClient();
  const enabled = !!client && isConnected && !!cwd;

  const query = useQuery({
    queryKey: checkoutStatusQueryKey(serverId, cwd),
    queryFn: async () => {
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      return await fetchCheckoutStatus({ client, serverId, cwd });
    },
    enabled,
    // Valid statuses stay fresh via pushes. A read while the worktree was
    // archived may have returned a missing-directory error as a successful RPC.
    staleTime: (query) => (query.state.data?.error ? 0 : Infinity),
    refetchOnMount: true,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  // This read runs outside the query: other screens share its cached status, and when the
  // read fails it leaves that status, its error state and a pending invalidation alone. The
  // query's own fetches, above, store whatever they are answered as before.
  const refresh = useCallback(async () => {
    if (!client || !enabled) return;
    await refreshCheckoutStatus({ queryClient, client, serverId, cwd });
  }, [client, cwd, enabled, queryClient, serverId]);

  useEffect(() => {
    if (!refreshOnWatch) return;
    // The query itself reads when there is no usable status yet.
    const cached = queryClient.getQueryData<CheckoutStatusPayload>(
      checkoutStatusQueryKey(serverId, cwd),
    );
    if (!cached || cached.error) return;
    void refresh();
  }, [cwd, queryClient, refresh, refreshOnWatch, serverId]);

  return {
    status: query.data ?? null,
    /** Read the status again now and store it if the read worked. */
    refresh,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isError: query.isError,
    error: query.error,
  };
}
