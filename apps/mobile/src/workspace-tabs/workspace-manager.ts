import type { AppSettings } from "@/hooks/use-settings/storage";
import { buildDeterministicWorkspaceTabId } from "@/workspace-tabs/identity";
import type { WorkspaceTab, WorkspaceTabTarget } from "@/workspace-tabs/model";

// The Workspace Manager is the workspace's Bot tab, pinned first: it reuses the singleton Bot tab
// identity so an already open Bot tab becomes the manager instead of a second copy.
const WORKSPACE_MANAGER_TARGET = { kind: "bot" } as const satisfies WorkspaceTabTarget;

/** Tab id of the Workspace Manager, the same as the singleton Bot tab. */
export const WORKSPACE_MANAGER_TAB_ID = buildDeterministicWorkspaceTabId(WORKSPACE_MANAGER_TARGET);

/** A fresh Workspace Manager tab, opened on the conversation view. */
export function createWorkspaceManagerTab(): WorkspaceTab {
  return {
    tabId: WORKSPACE_MANAGER_TAB_ID,
    target: WORKSPACE_MANAGER_TARGET,
    createdAt: Date.now(),
  };
}

/** Whether this device opted in to the pinned Workspace Manager tab. */
export function isWorkspaceManagerTabEnabled(
  settings: Pick<AppSettings, "experimentalFeatures" | "workspaceManagerTab">,
): boolean {
  return settings.experimentalFeatures && settings.workspaceManagerTab;
}
