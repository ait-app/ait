import { useMemo } from "react";
import type { ForgeSearchKind } from "@ait/protocol/messages";
import type { ForgeRef } from "@/git/forge-refs";
import { useForgeSearchQuery } from "@/git/use-forge-search-query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { describeForgeLinkItem, selectForgeLinkItem, type ForgeLinkDetails } from "./model";

// Stable arrays: the search hook builds its query key from them on every render.
const FORGE_LINK_KINDS: Record<ForgeRef["kind"], ForgeSearchKind[]> = {
  change_request: ["change_request"],
  issue: ["issue"],
};

export interface ForgeLinkLookup {
  details: ForgeLinkDetails | null;
  isFetching: boolean;
}

/**
 * What an issue or change-request link points at, looked up in the workspace's repository.
 *
 * It is the composer's forge search, asked for one number in every state: most links in a
 * conversation point at work that has since merged or closed, which the open-only search the
 * composer's picker uses would not find. The link's state icon and its hover card ask the same
 * question, so they share one request.
 */
export function useForgeLinkLookup({
  serverId,
  cwd,
  forgeRef,
}: {
  serverId: string;
  cwd: string;
  forgeRef: ForgeRef;
}): ForgeLinkLookup {
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supportsForgeSearch = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.forgeSearch === true,
  );
  const query = useForgeSearchQuery({
    client,
    serverId,
    cwd,
    query: String(forgeRef.number),
    kinds: FORGE_LINK_KINDS[forgeRef.kind],
    state: "all",
    enabled: isConnected,
    supportsForgeSearch,
  });
  const item = query.data ? selectForgeLinkItem(query.data.items, forgeRef) : null;
  const details = useMemo(() => (item ? describeForgeLinkItem(item) : null), [item]);
  return { details, isFetching: query.isFetching };
}
