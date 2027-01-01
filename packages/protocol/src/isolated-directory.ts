import { z } from "zod";

/** An isolated copy of a directory outside Git, whose changes can return to the original. */
export const IsolatedDirectorySchema = z.object({
  // The directory that was copied.
  sourceDirectory: z.string(),
});

// Send only when the host advertises `workspaceDirectoryApply`. Writes the changes made in the
// workspace since its creation, or since the last apply that wrote them, to the original
// directory.
export const WorkspaceDirectoryApplyRequestSchema = z.object({
  type: z.literal("workspace.directory.apply.request"),
  requestId: z.string(),
  workspaceId: z.string().min(1),
  // Overwrite files that also changed in the original directory.
  force: z.boolean().optional(),
});

export const WorkspaceDirectoryApplyResponseSchema = z.object({
  type: z.literal("workspace.directory.apply.response"),
  payload: z.object({
    requestId: z.string(),
    workspaceId: z.string(),
    written: z.number().int().nonnegative(),
    deleted: z.number().int().nonnegative(),
    // Paths relative to the original directory that changed on both sides. When there are any,
    // nothing was written.
    conflicts: z.array(z.string()),
    error: z.string().nullable().optional().default(null),
    errorCode: z.string().optional(),
  }),
});

export type IsolatedDirectory = z.infer<typeof IsolatedDirectorySchema>;
