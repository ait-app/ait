import { z } from "zod";

export const WorkspaceStorageGetRequestSchema = z.object({
  type: z.literal("workspace.storage.get.request"),
  requestId: z.string(),
});

/** Starts a scan unless one is running. Answers at once; poll `get` while `state` is `scanning`. */
export const WorkspaceStorageScanRequestSchema = z.object({
  type: z.literal("workspace.storage.scan.request"),
  requestId: z.string(),
});

/**
 * One Workspace's directory as the scan saw it. `bytes` is the disk space allocated under `path`
 * and is set only once `status` is `measured`; with `truncated` it is a lower bound, because the
 * host stopped counting a very large directory. `reclaimPath` is the directory the host deletes
 * once no unarchived Workspace uses it or anything in it, and `null` when archiving this Workspace
 * never deletes files. It equals `path` for a worktree the host created, and is a folder around
 * `path` for a Workspace opened inside a super workspace directory. A host always sends it: an
 * entry without it is refused, so that a client never reads "keeps its files" out of an omission.
 */
export const WorkspaceStorageEntrySchema = z.object({
  workspaceId: z.string().min(1),
  path: z.string(),
  reclaimPath: z.string().nullable(),
  status: z.enum(["pending", "measured", "missing", "failed"]),
  bytes: z.number().int().nonnegative().nullish(),
  truncated: z.boolean().optional(),
});

/**
 * The host's current or last scan, kept in memory until the next one or a daemon restart.
 * `entries` holds the Workspaces that were unarchived when the scan started and is not updated
 * when one is archived afterwards.
 */
export const WorkspaceStorageSchema = z.object({
  state: z.enum(["idle", "scanning", "complete"]),
  startedAt: z.string().nullish(),
  completedAt: z.string().nullish(),
  entries: z.array(WorkspaceStorageEntrySchema),
});

export const WorkspaceStorageGetResponseSchema = z.object({
  type: z.literal("workspace.storage.get.response"),
  payload: WorkspaceStorageSchema.extend({ requestId: z.string() }),
});

export const WorkspaceStorageScanResponseSchema = z.object({
  type: z.literal("workspace.storage.scan.response"),
  payload: WorkspaceStorageSchema.extend({ requestId: z.string() }),
});

export const WORKSPACE_STORAGE_METHODS = [
  WorkspaceStorageGetRequestSchema.shape.type.value,
  WorkspaceStorageScanRequestSchema.shape.type.value,
] as const;

export type WorkspaceStorage = z.infer<typeof WorkspaceStorageSchema>;
export type WorkspaceStorageEntry = z.infer<typeof WorkspaceStorageEntrySchema>;
