import { z } from "zod";

/**
 * Project key of the synthetic Project that holds a host's super workspaces: workspaces that
 * span several Git projects. It is the same on every host, so clients group them together.
 */
export const SUPER_WORKSPACE_PROJECT_KEY = "ait-super-workspace";

/** Most projects one super workspace may span. */
export const SUPER_WORKSPACE_MAX_PROJECTS = 16;

// Send only when the host advertises `workspaceSuper`; older daemons reject the
// unknown source kind as an invalid message.
export const SuperWorkspaceSourceSchema = z.object({
  kind: z.literal("super_workspace"),
  // Git projects of this host, without duplicates; each gets one worktree.
  projectIds: z.array(z.string().min(1)).min(1).max(SUPER_WORKSPACE_MAX_PROJECTS),
  // Names the workspace directory and the new branch of every member.
  worktreeSlug: z.string().optional(),
});

export const SuperWorkspaceSchema = z.object({
  members: z.array(
    z.object({
      // The member's own Git project on the same host.
      projectId: z.string(),
      // Directory name below the workspace directory.
      name: z.string(),
      // Absolute path of the member checkout.
      worktreeRoot: z.string(),
      // Branch created for the member.
      branch: z.string(),
    }),
  ),
});

// Send only when the host advertises `workspaceSuperMembers`. The host checks the project out
// into a new worktree on the branch the other members use.
export const SuperWorkspaceMemberAddRequestSchema = z.object({
  type: z.literal("workspace.member.add.request"),
  requestId: z.string(),
  workspaceId: z.string().min(1),
  // An active Git project of the same host.
  projectId: z.string().min(1),
});

// Deletes the member's worktree with its uncommitted changes. The branch stays.
export const SuperWorkspaceMemberRemoveRequestSchema = z.object({
  type: z.literal("workspace.member.remove.request"),
  requestId: z.string(),
  workspaceId: z.string().min(1),
  // The member's `projectId`.
  projectId: z.string().min(1),
});

export type SuperWorkspace = z.infer<typeof SuperWorkspaceSchema>;
