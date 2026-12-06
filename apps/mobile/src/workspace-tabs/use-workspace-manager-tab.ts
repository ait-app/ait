import { useEffect } from "react";
import { useSettings } from "@/hooks/use-settings";
import { useHostFeature } from "@/runtime/host-features";
import { useWorkspaceLayoutStore, type WorkspaceLayout } from "@/stores/workspace-layout-store";
import { isWorkspaceManagerTabEnabled } from "@/workspace-tabs/workspace-manager";

interface UseWorkspaceManagerTabInput {
  serverId: string;
  workspaceKey: string | null;
  /** The workspace's current layout; every change re-checks that the manager is still first. */
  layout: WorkspaceLayout | null;
  /** False until the persisted layout has loaded, so pinning never races hydration. */
  ready: boolean;
}

/**
 * Keeps the Workspace Manager tab pinned first in the workspace while the experimental setting is
 * on and the host serves workspace Bots, and releases it to an ordinary Bot tab otherwise.
 */
export function useWorkspaceManagerTab(input: UseWorkspaceManagerTabInput): void {
  const { serverId, workspaceKey, layout, ready } = input;
  const settingEnabled = useSettings(isWorkspaceManagerTabEnabled);
  const supported = useHostFeature(serverId, "workspaceBots");
  const pinned = settingEnabled && supported;
  useEffect(() => {
    if (!ready || !workspaceKey) return;
    useWorkspaceLayoutStore.getState().setWorkspaceManagerPinned(workspaceKey, pinned);
  }, [layout, pinned, ready, workspaceKey]);
}
