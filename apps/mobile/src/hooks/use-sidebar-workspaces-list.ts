import { getHostGroupServerIds } from "@/hosts/host-groups";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceDirectoryServerIds } from "@/stores/session-store-hooks";
import { workspaceEqualityFns } from "@/stores/session-store-hooks/selectors";
import { useHostProjects } from "@/projects/host-projects";
import { getHostRuntimeStore, useHostRegistryLoaded, useHosts } from "@/runtime/host-runtime";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import {
  buildSidebarWorkspacePlacementModel,
  createProjectStatusSelector,
  deriveSidebarLoadingState,
  type SidebarProjectEntry,
  type SidebarWorkspacePlacement,
} from "./sidebar-workspaces-view-model";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";

export {
  type SidebarWorkspacePlacement,
  type SidebarProjectEntry,
  type SidebarStateBucket,
  type SidebarWorkspaceEntry,
} from "./sidebar-workspaces-view-model";

/**
 * Aggregate status for a project's workspaces, for the collapsed project row.
 *
 * `SidebarProjectEntry` is structural — it carries workspace identity but no status — and
 * `ProjectBlock` is memoized on that stable reference, so the row can't learn about a
 * child's status without its own subscription. Returns a primitive, so status churn in a
 * project only re-renders the row when the aggregate actually moves.
 *
 * Pass `enabled: false` while the project is expanded: the child rows show their own dots
 * and the selector is pure cost.
 */
export function useSidebarProjectStatusBucket(input: {
  workspaces: readonly SidebarWorkspacePlacement[];
  enabled: boolean;
}): SidebarStateBucket | null {
  const { workspaces, enabled } = input;
  const pendingCreateAttempts = useStoreWithEqualityFn(
    useCreateFlowStore,
    (state) => state.pendingByDraftId,
    workspaceEqualityFns.deep,
  );

  const selector = useMemo(
    () => (enabled ? createProjectStatusSelector(workspaces, pendingCreateAttempts) : () => null),
    [enabled, pendingCreateAttempts, workspaces],
  );

  return useStoreWithEqualityFn(useSessionStore, selector, Object.is);
}

const EMPTY_PROJECTS: SidebarProjectEntry[] = [];
const EMPTY_WORKSPACES: SidebarWorkspacePlacement[] = [];
const EMPTY_PROJECT_NAMES = new Map<string, string>();

export interface SidebarWorkspacesListResult {
  workspacePlacements: SidebarWorkspacePlacement[];
  projects: SidebarProjectEntry[];
  projectNamesByViewKey: Map<string, string>;
  isLoading: boolean;
  isInitialLoad: boolean;
  /** Refreshes every visible host; settles once each host's refresh has finished or failed. */
  refreshAll: () => Promise<void>;
}

// Closing the last directory consumer releases all three host subscriptions.
// A quick reopen would then re-fetch the whole directory during the next tap.
const SIDEBAR_RELEASE_DELAY_MS = 1500;

function useSidebarDirectoryDemand(serverIds: readonly string[], active: boolean) {
  const runtime = getHostRuntimeStore();
  const release = useRef<(() => void) | null>(null);
  // A host/filter change or unmount must always retire the old leases immediately.
  useEffect(
    () => () => {
      release.current?.();
      release.current = null;
    },
    [runtime, serverIds],
  );

  useEffect(() => {
    if (active) {
      if (release.current) return;
      const leases = serverIds.map((id) => runtime.acquireDirectoryDemand(id));
      release.current = () => leases.forEach((stop) => stop());
      return;
    }
    if (!release.current) return;
    const timer = setTimeout(() => {
      release.current?.();
      release.current = null;
    }, SIDEBAR_RELEASE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [active, runtime, serverIds]);
}

export function useSidebarWorkspacesList(options?: {
  hostFilters?: readonly string[];
  enabled?: boolean;
}): SidebarWorkspacesListResult {
  const runtime = getHostRuntimeStore();
  // Filters reconcile against every saved host, but only available hosts contribute workspaces:
  // a saved relay host the account no longer reports must not keep showing its cached workspaces.
  const allHosts = useHosts();
  const availableHosts = useHosts({ availableOnly: true });
  const hostRegistryLoaded = useHostRegistryLoaded();
  const allServerIds = useMemo(() => allHosts.map((host) => host.serverId), [allHosts]);
  const availableServerIds = useMemo(
    () => availableHosts.map((host) => host.serverId),
    [availableHosts],
  );

  const storeHostFilters = useSidebarViewStore((state) => state.hostFilters);
  const hostFilters = options?.hostFilters ?? storeHostFilters;
  const reconcileHostFilters = useSidebarViewStore((state) => state.reconcileHostFilters);
  const isActive = options?.enabled !== false;

  const serverIds = useMemo(() => {
    if (hostFilters.length === 0) {
      return availableServerIds;
    }
    const selected = new Set(hostFilters.flatMap((id) => getHostGroupServerIds(allHosts, id)));
    // Registry has settled but none of the pinned hosts still exist — fall back to every
    // host rather than leaving the sidebar empty. A pinned host that is only unavailable
    // keeps its filter and shows nothing until it returns.
    if (hostRegistryLoaded && !allServerIds.some((id) => selected.has(id))) {
      return availableServerIds;
    }
    return availableServerIds.filter((id) => selected.has(id));
  }, [allHosts, allServerIds, availableServerIds, hostFilters, hostRegistryLoaded]);
  useSidebarDirectoryDemand(serverIds, isActive);

  useEffect(() => {
    if (!hostRegistryLoaded) {
      return;
    }
    reconcileHostFilters(allServerIds);
  }, [allServerIds, hostRegistryLoaded, reconcileHostFilters]);

  const directoryServerIds = useWorkspaceDirectoryServerIds(serverIds);

  const hostProjects = useHostProjects(directoryServerIds);

  const sidebarModel = useMemo(
    () =>
      buildSidebarWorkspacePlacementModel({
        projects: hostProjects,
      }),
    [hostProjects],
  );

  const projects = sidebarModel.projects.length > 0 ? sidebarModel.projects : EMPTY_PROJECTS;
  const workspacePlacements =
    sidebarModel.workspaces.length > 0 ? sidebarModel.workspaces : EMPTY_WORKSPACES;
  const projectNamesByViewKey =
    sidebarModel.projectNamesByViewKey.size > 0
      ? sidebarModel.projectNamesByViewKey
      : EMPTY_PROJECT_NAMES;

  const refreshAll = useCallback(async () => {
    if (!isActive) return;
    await Promise.allSettled(
      serverIds.map((serverId) =>
        runtime.refreshDirectories(serverId).catch((error) => {
          console.error("[WorkspaceFetch][sidebar-refresh] failed", {
            serverId,
            error,
          });
        }),
      ),
    );
  }, [isActive, runtime, serverIds]);

  const loadingState = deriveSidebarLoadingState({
    isActive,
    serverIds,
    hydratedServerIds: directoryServerIds,
    hasProjects: projects.length > 0,
  });

  return {
    workspacePlacements,
    projects,
    projectNamesByViewKey,
    ...loadingState,
    refreshAll,
  };
}
