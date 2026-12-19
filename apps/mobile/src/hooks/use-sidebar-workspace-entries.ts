import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { useStoreWithEqualityFn } from "zustand/traditional";
import type { CheckoutPrStatusPayload } from "@/git/pr-status";
import { checkoutPrStatusQueryKey, checkoutPrStatusQueryKind } from "@/git/query-keys";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { useSessionStore } from "@/stores/session-store";
import {
  areSidebarWorkspaceSessionsEqual,
  buildSidebarWorkspaceEntries,
  selectSidebarWorkspaceSessions,
  type SidebarWorkspaceEntry,
  type SidebarWorkspacePlacement,
  type SidebarWorkspaceSession,
} from "./sidebar-workspaces-view-model";

const EMPTY_ENTRIES = new Map<string, SidebarWorkspaceEntry>();
const EMPTY_SESSIONS: SidebarWorkspaceSession[] = [];
const EMPTY_PENDING_CREATE_ATTEMPTS: Record<string, never> = {};

export function useSidebarWorkspaceEntries(
  placements: readonly SidebarWorkspacePlacement[],
  enabled = true,
): ReadonlyMap<string, SidebarWorkspaceEntry> {
  const serverIds = useMemo(
    () => Array.from(new Set(placements.map((placement) => placement.serverId))),
    [placements],
  );
  const sessions = useStoreWithEqualityFn(
    useSessionStore,
    (state) =>
      enabled ? selectSidebarWorkspaceSessions(state.sessions, serverIds) : EMPTY_SESSIONS,
    areSidebarWorkspaceSessionsEqual,
  );
  const pendingCreateAttempts = useCreateFlowStore((state) =>
    enabled ? state.pendingByDraftId : EMPTY_PENDING_CREATE_ATTEMPTS,
  );
  const previousEntriesRef = useRef<ReadonlyMap<string, SidebarWorkspaceEntry>>(EMPTY_ENTRIES);
  const queryClient = useQueryClient();
  const prRevision = useRef(0);

  // One passive subscription for the list. Observing a query per row would keep
  // inactive checkouts alive and could trigger a Forge request for each of them.
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!enabled || serverIds.length === 0) return () => {};
      // Recheck any writes between render and subscription on mount or resume.
      prRevision.current++;
      return queryClient.getQueryCache().subscribe(({ query, type }) => {
        if (type !== "updated" && type !== "removed") return;
        const [kind, serverId] = query.queryKey;
        if (kind !== checkoutPrStatusQueryKind || typeof serverId !== "string") return;
        if (!serverIds.includes(serverId)) return;
        prRevision.current++;
        notify();
      });
    },
    [enabled, queryClient, serverIds],
  );

  const getSnapshot = useMemo(() => {
    let previousEntries = previousEntriesRef.current;
    let lastRead = -1;
    return () => {
      if (!enabled || lastRead === prRevision.current) return previousEntries;
      if (!placements.length || !sessions.length) return EMPTY_ENTRIES;
      lastRead = prRevision.current;
      previousEntries = buildSidebarWorkspaceEntries({
        placements,
        sessions,
        pendingCreateAttempts,
        previousEntries,
        readCheckoutPr(serverId, cwd) {
          const query = queryClient.getQueryState<CheckoutPrStatusPayload>(
            checkoutPrStatusQueryKey(serverId, cwd),
          );
          // The pane retains the last result while refetching. An invalidated
          // inactive query may have missed pushes, e.g. during a reconnect.
          if (query?.isInvalidated && query.fetchStatus === "idle") return undefined;
          return query?.data;
        },
      });
      return previousEntries;
    };
  }, [enabled, pendingCreateAttempts, placements, queryClient, sessions]);
  const entries = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  previousEntriesRef.current = entries;
  return entries;
}
