import { z } from "zod";

/**
 * Files a host saved at the end of a turn. `commit` names them in the storage `backend`; it is
 * not a Git commit. Absent from the Timeline entry where the host cannot save files.
 */
export const TurnCheckpointSchema = z.object({
  backend: z.string(),
  commit: z.string().min(1),
});

// Send only when the host advertises `workspaceTurnCheckpoints`. Replaces the files of the
// workspace's checkout; the host saves the replaced ones first and leaves Git's HEAD alone.
export const WorkspaceTurnRewindRequestSchema = z.object({
  type: z.literal("workspace.turn.rewind.request"),
  requestId: z.string(),
  workspaceId: z.string().min(1),
  commit: z.string().min(1),
});

// Creates a workspace with the files of the checkpoint, on a new branch from the source's
// current Git commit. The source stays as it is.
export const WorkspaceTurnForkRequestSchema = z.object({
  type: z.literal("workspace.turn.fork.request"),
  requestId: z.string(),
  sourceWorkspaceId: z.string().min(1),
  commit: z.string().min(1),
  // Derived from the source's branch when absent; the host adds a suffix when it is taken.
  branchName: z.string().optional(),
  title: z.string().optional(),
});

export const WorkspaceTurnRewindResponseSchema = z.object({
  type: z.literal("workspace.turn.rewind.response"),
  payload: z.object({
    // The checkpoint the files are at now, or null when they stayed.
    commit: z.string().nullable(),
    error: z.string().nullable(),
    // `workspace_busy` while an agent works in the checkout.
    errorCode: z.string().optional(),
    requestId: z.string(),
  }),
});

export type TurnCheckpoint = z.infer<typeof TurnCheckpointSchema>;
