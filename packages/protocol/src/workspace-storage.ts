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
 * Saves the workspaces of one shared storage pool (or of every pool when `pool` is omitted), takes
 * the idle ones offline, compacts, and brings them back.
 */
export const WorkspaceStorageCompactRequestSchema = z.object({
  type: z.literal("workspace.storage.compact.request"),
  requestId: z.string(),
  pool: z.string().min(1).optional(),
});

/** Checks the health of one shared storage pool, or of every pool when `pool` is omitted. */
export const WorkspaceStorageDoctorRequestSchema = z.object({
  type: z.literal("workspace.storage.doctor.request"),
  requestId: z.string(),
  pool: z.string().min(1).optional(),
});

/**
 * Usage of one pool in which the host keeps the files of several workspaces deduplicated. `pool` is
 * an opaque identifier for requests and grouping, never something to show.
 */
export const WorkspaceStorageSharedPoolSchema = z.object({
  pool: z.string().min(1),
  physicalBytes: z.number().int().nonnegative(),
  logicalBytes: z.number().int().nonnegative(),
  storedBytes: z.number().int().nonnegative(),
  reusableBytes: z.number().int().nonnegative(),
  activeWorkspaces: z.number().int().nonnegative(),
  needsCompact: z.boolean(),
});

/**
 * One Workspace's directory as the scan saw it. `bytes` is the disk space allocated under `path`
 * (or the logical size when `sharedPool` names the pool that holds the files) and is set only once
 * `status` is `measured`; with `truncated` it is a lower bound, because the host stopped counting
 * a very large directory. `reclaimPath` is the directory the host deletes once no unarchived
 * Workspace uses it or anything in it, and `null` when archiving this Workspace never deletes
 * files. It equals `path` for a worktree the host created, and is a folder around `path` for a
 * Workspace opened inside a super workspace directory. A host always sends it: an entry without
 * it is refused, so that a client never reads "keeps its files" out of an omission.
 */
export const WorkspaceStorageEntrySchema = z.object({
  workspaceId: z.string().min(1),
  path: z.string(),
  reclaimPath: z.string().nullable(),
  status: z.enum(["pending", "measured", "missing", "failed"]),
  bytes: z.number().int().nonnegative().nullish(),
  truncated: z.boolean().optional(),
  sharedPool: z.string().min(1).optional(),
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
  sharedPools: z.array(WorkspaceStorageSharedPoolSchema).optional(),
});

export const WorkspaceStorageCompactOutcomeSchema = z.object({
  pool: z.string().min(1),
  freedBytes: z.number().int().nonnegative(),
  physicalBytesBefore: z.number().int().nonnegative(),
  physicalBytesAfter: z.number().int().nonnegative(),
  busyWorkspaces: z.number().int().nonnegative(),
});

export const WorkspaceStorageCompactResultSchema = z.object({
  outcomes: z.array(WorkspaceStorageCompactOutcomeSchema),
  sharedPools: z.array(WorkspaceStorageSharedPoolSchema).optional(),
});

export const WorkspaceStorageDoctorOutcomeSchema = z.object({
  pool: z.string().min(1),
  ok: z.boolean(),
  /** Diagnostic that can be shown; absent when the host has none that means anything to a user. */
  message: z.string().nullish(),
});

export const WorkspaceStorageDoctorResultSchema = z.object({
  outcomes: z.array(WorkspaceStorageDoctorOutcomeSchema),
});

export const WorkspaceStorageGetResponseSchema = z.object({
  type: z.literal("workspace.storage.get.response"),
  payload: WorkspaceStorageSchema.extend({ requestId: z.string() }),
});

export const WorkspaceStorageScanResponseSchema = z.object({
  type: z.literal("workspace.storage.scan.response"),
  payload: WorkspaceStorageSchema.extend({ requestId: z.string() }),
});

export const WorkspaceStorageCompactResponseSchema = z.object({
  type: z.literal("workspace.storage.compact.response"),
  payload: WorkspaceStorageCompactResultSchema.extend({ requestId: z.string() }),
});

export const WorkspaceStorageDoctorResponseSchema = z.object({
  type: z.literal("workspace.storage.doctor.response"),
  payload: WorkspaceStorageDoctorResultSchema.extend({ requestId: z.string() }),
});

export const WORKSPACE_STORAGE_METHODS = [
  WorkspaceStorageGetRequestSchema.shape.type.value,
  WorkspaceStorageScanRequestSchema.shape.type.value,
] as const;

export const WORKSPACE_STORAGE_MAINTENANCE_METHODS = [
  WorkspaceStorageCompactRequestSchema.shape.type.value,
  WorkspaceStorageDoctorRequestSchema.shape.type.value,
] as const;

export type WorkspaceStorage = z.infer<typeof WorkspaceStorageSchema>;
export type WorkspaceStorageEntry = z.infer<typeof WorkspaceStorageEntrySchema>;
export type WorkspaceStorageSharedPool = z.infer<typeof WorkspaceStorageSharedPoolSchema>;
export type WorkspaceStorageCompactOutcome = z.infer<typeof WorkspaceStorageCompactOutcomeSchema>;
export type WorkspaceStorageCompactResult = z.infer<typeof WorkspaceStorageCompactResultSchema>;
export type WorkspaceStorageDoctorOutcome = z.infer<typeof WorkspaceStorageDoctorOutcomeSchema>;
export type WorkspaceStorageDoctorResult = z.infer<typeof WorkspaceStorageDoctorResultSchema>;
