import type { RetainedCheckout } from "@ait/protocol/messages";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import {
  clearWorkspaceArchivePending,
  markWorkspaceArchivePending,
} from "@/contexts/session-workspace-upserts";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { resolveWorkspaceMapKeyByIdentity } from "@/utils/workspace-identity";

export interface WorkspaceArchiveTarget {
  serverId: string;
  workspaceId: string;
}

/** How long an archive stays undoable before the client sends it (ADR-347). */
export const WORKSPACE_ARCHIVE_UNDO_WINDOW_MS = 6000;

interface WorkspaceArchiveClient {
  archiveWorkspace: (
    workspaceId: string,
    requestId?: string,
    options?: { discardUnsaved?: boolean },
  ) => Promise<{ error: string | null; retainedCheckout?: RetainedCheckout }>;
}

export type WorkspaceArchiveOutcome =
  | { kind: "undone" }
  | { kind: "archived"; retainedCheckout: RetainedCheckout | null };

interface OptimisticWorkspaceArchiveSnapshot {
  workspace: WorkspaceDescriptor | null;
}

function hideWorkspaceOptimistically(
  workspace: WorkspaceArchiveTarget,
): OptimisticWorkspaceArchiveSnapshot {
  const workspaces = useSessionStore.getState().sessions[workspace.serverId]?.workspaces;
  const workspaceKey = resolveWorkspaceMapKeyByIdentity({
    workspaces,
    workspaceId: workspace.workspaceId,
  });
  const snapshot = workspaceKey ? (workspaces?.get(workspaceKey) ?? null) : null;
  markWorkspaceArchivePending({
    serverId: workspace.serverId,
    workspaceId: workspace.workspaceId,
  });
  getHostRuntimeStore().removeWorkspaceSnapshot(workspace.serverId, workspace.workspaceId);
  return { workspace: snapshot };
}

function restoreOptimisticallyHiddenWorkspace(input: {
  serverId: string;
  workspaceId: string;
  snapshot: OptimisticWorkspaceArchiveSnapshot;
}): void {
  clearWorkspaceArchivePending({
    serverId: input.serverId,
    workspaceId: input.workspaceId,
  });
  if (input.snapshot.workspace) {
    getHostRuntimeStore().acceptWorkspaceSnapshots(input.serverId, [input.snapshot.workspace]);
  }
}

async function archiveWorkspaceOrThrow(input: {
  client: WorkspaceArchiveClient;
  workspaceId: string;
  discardUnsaved: boolean;
}): Promise<RetainedCheckout | null> {
  const payload = await input.client.archiveWorkspace(
    input.workspaceId,
    undefined,
    input.discardUnsaved ? { discardUnsaved: true } : undefined,
  );
  if (payload.error) {
    throw new Error(payload.error);
  }
  return payload.retainedCheckout ?? null;
}

/**
 * Hide the workspace at once and archive it on the daemon, restoring it when the daemon rejects.
 *
 * `waitForUndo` holds the request back while the person can still undo: it resolves true to undo,
 * which restores the workspace without contacting the daemon. `discardUnsaved` is only for a person
 * who confirmed losing uncommitted changes or unpushed commits; otherwise the daemon keeps such a
 * checkout on disk and reports it as `retainedCheckout`.
 */
export async function archiveWorkspaceOptimistically(input: {
  client: WorkspaceArchiveClient;
  workspace: WorkspaceArchiveTarget;
  discardUnsaved?: boolean;
  waitForUndo?: () => Promise<boolean>;
}): Promise<WorkspaceArchiveOutcome> {
  const snapshot = hideWorkspaceOptimistically(input.workspace);

  try {
    if (input.waitForUndo && (await input.waitForUndo())) {
      restoreOptimisticallyHiddenWorkspace({
        serverId: input.workspace.serverId,
        workspaceId: input.workspace.workspaceId,
        snapshot,
      });
      return { kind: "undone" };
    }
    const retainedCheckout = await archiveWorkspaceOrThrow({
      client: input.client,
      workspaceId: input.workspace.workspaceId,
      discardUnsaved: input.discardUnsaved ?? false,
    });
    return { kind: "archived", retainedCheckout };
  } catch (error) {
    restoreOptimisticallyHiddenWorkspace({
      serverId: input.workspace.serverId,
      workspaceId: input.workspace.workspaceId,
      snapshot,
    });
    throw error;
  }
}
