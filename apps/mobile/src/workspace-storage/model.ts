import type {
  WorkspaceStorageEntry,
  WorkspaceStorageLayerFsStore,
} from "@ait/protocol/workspace-storage";
import { buildWorktreeArchiveRiskReasons } from "@/git/worktree-archive-warning";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { normalizeWorkspaceOpaqueId } from "@/utils/workspace-identity";

/** One listed Workspace: what the host measured, joined with the Workspace as this client has it. */
export interface StorageRow {
  workspaceId: string;
  workspace: WorkspaceDescriptor;
  path: string;
  status: WorkspaceStorageEntry["status"];
  /** Disk space under `path`; set only when `status` is `measured`. */
  bytes: number | null;
  /** The host stopped counting: `bytes` is a lower bound. */
  truncated: boolean;
  /**
   * The directory the host deletes once no Workspace uses it or anything in it; null when
   * archiving keeps the files. It is `path` for a worktree the host created, and a folder around
   * `path` for a Workspace opened inside a super workspace directory.
   */
  reclaimPath: string | null;
  /** Backing LayerFS Store identifier when measured via LayerFS instead of a directory walk. */
  layerfsStore: string | null;
}

/** Aggregated physical vs logical usage across all LayerFS Stores on this host. */
export interface LayerFsSummary {
  stores: readonly WorkspaceStorageLayerFsStore[];
  /** Combined logical bytes across all LayerFS Stores (or measured LayerFS workspace rows). */
  logicalBytes: number;
  /** Combined actual disk bytes occupied by all LayerFS Store databases and packs. */
  physicalBytes: number;
  /** Combined deduplicated and compressed pack bytes. */
  storedBytes: number;
  /** Disk space saved through deduplication and compression: `max(0, logicalBytes - physicalBytes)`. */
  savedBytes: number;
  /** Percentage of logical size saved (0–100), or `null` when `logicalBytes` is 0. */
  savedPercent: number | null;
  /** Reclaimable bytes awaiting compaction across all Stores. */
  reusableBytes: number;
  /** Total currently mounted workspaces backed by LayerFS Stores. */
  mountedWorkspaces: number;
  /** Whether any Store reports deferred branches or reclaimable space awaiting compaction. */
  needsCompact: boolean;
}

/** A size that may be a lower bound: the host stopped counting, or measured only part of it. */
export interface Measure {
  bytes: number;
  exact: boolean;
}

/** A directory the host deletes when a selection is archived. */
export interface DeletedDirectory {
  path: string;
  size: Measure;
  /** The selected rows whose Workspaces are in it. */
  rows: StorageRow[];
  /**
   * It holds more than one Workspace's own worktree: a super workspace directory with a worktree
   * of every member project, or a worktree with another checkout inside it. This client cannot
   * see what else is in it or whether that has changes.
   */
  wholeFolder: boolean;
  /**
   * The selected rows in it that are repositories of their own rather than worktrees: their
   * commits exist nowhere else on the host and go with the directory.
   */
  repositories: StorageRow[];
  /**
   * The scan did not find it. The host deletes it all the same if it is back by the time of the
   * archive, say on a disk that was unplugged, so it is announced, with a size of nothing.
   */
  missing: boolean;
}

/**
 * A directory the host owns that a selection would leave on disk, as far as this client can tell,
 * because Workspaces outside the selection are in it. The host decides from resolved paths and
 * its own list, so this is never a promise that the files stay.
 */
export interface HeldDirectory {
  path: string;
  /** The selected rows in it. */
  rows: StorageRow[];
  /** Names of the Workspaces that appear to keep it. */
  users: string[];
}

/** What archiving a selection does to the host's disk. */
export interface ArchiveEffect {
  deleted: DeletedDirectory[];
  held: HeldDirectory[];
  /** Measured space of `deleted`. */
  freed: Measure;
}

function workspaceKey(id: string): string {
  return normalizeWorkspaceOpaqueId(id) ?? id;
}

/** Largest first; a directory still being measured comes before one that could not be. */
function rank(row: StorageRow): number {
  if (row.status === "measured") return 0;
  return row.status === "pending" ? 1 : 2;
}

/**
 * The rows of a scan, largest first. An entry whose Workspace this client no longer has was
 * archived after the scan started and is left out.
 */
export function buildStorageRows(
  entries: readonly WorkspaceStorageEntry[],
  workspaces: Iterable<WorkspaceDescriptor>,
): StorageRow[] {
  const byId = new Map<string, WorkspaceDescriptor>();
  for (const workspace of workspaces) {
    byId.set(workspaceKey(workspace.id), workspace);
  }
  const rows: StorageRow[] = [];
  for (const entry of entries) {
    const workspaceId = workspaceKey(entry.workspaceId);
    const workspace = byId.get(workspaceId);
    if (!workspace || workspace.archivingAt !== null) continue;
    const measured = entry.status === "measured" && typeof entry.bytes === "number";
    rows.push({
      workspaceId,
      workspace,
      path: entry.path,
      status: entry.status === "measured" && !measured ? "failed" : entry.status,
      bytes: measured ? (entry.bytes ?? null) : null,
      truncated: measured && entry.truncated === true,
      reclaimPath: entry.reclaimPath,
      layerfsStore: entry.layerfsStore ?? null,
    });
  }
  return rows.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (b.bytes ?? 0) - (a.bytes ?? 0) ||
      a.workspace.name.localeCompare(b.workspace.name),
  );
}

/**
 * The Workspaces this client has that the scan does not: created, restored or first seen after it
 * started. The host keeps a directory for them all the same.
 */
export function unlistedWorkspaces(
  entries: readonly WorkspaceStorageEntry[],
  workspaces: Iterable<WorkspaceDescriptor>,
): WorkspaceDescriptor[] {
  const listed = new Set(entries.map((entry) => workspaceKey(entry.workspaceId)));
  return [...workspaces].filter(
    (workspace) => workspace.archivingAt === null && !listed.has(workspaceKey(workspace.id)),
  );
}

/** How far a scan is: directories with a final status out of all listed. */
export function scanProgress(rows: readonly StorageRow[]): { done: number; total: number } {
  return { done: rows.filter((row) => row.status !== "pending").length, total: rows.length };
}

/** Whether `path` is `root` or lies below it; the host reports `/` or `\` separated paths. */
function within(path: string, root: string): boolean {
  if (path === root) return true;
  if (!path.startsWith(root)) return false;
  return /[\\/]$/.test(root) || /[\\/]/.test(path.charAt(root.length));
}

/** The measured directories of `rows`, each once, without those inside another of them. */
function outermost(rows: readonly StorageRow[]): StorageRow[] {
  const byPath = new Map<string, StorageRow>();
  for (const row of rows) {
    if (row.bytes !== null && !byPath.has(row.path)) byPath.set(row.path, row);
  }
  const directories = [...byPath.values()];
  return directories.filter(
    (row) => !directories.some((other) => other !== row && within(row.path, other.path)),
  );
}

function sum(rows: readonly StorageRow[]): Measure {
  return {
    bytes: rows.reduce((total, row) => total + (row.bytes ?? 0), 0),
    exact: rows.every((row) => !row.truncated),
  };
}

/**
 * Disk space of the listed rows. A directory several Workspaces share counts once, and so does
 * one inside another: a Workspace opened in a super workspace is part of that directory's size.
 */
export function measuredTotal(rows: readonly StorageRow[]): Measure {
  return sum(outermost(rows));
}

/**
 * Whether `row`, a row in the deleted directory `root`, shows that `root` is more than one
 * Workspace's own worktree: a super workspace, a Workspace that is not a worktree, or one whose
 * directory lies below `root`.
 */
function inWholeFolder(row: StorageRow, root: string): boolean {
  return (
    Boolean(row.workspace.superWorkspace) ||
    row.path !== root ||
    row.workspace.workspaceKind !== "worktree"
  );
}

/**
 * What the host does to its directories when `selected` is archived. It deletes a directory it
 * owns once no Workspace is left in it, so every other row using the directory, and every
 * Workspace of `unlisted` inside it, has to be gone first; otherwise the directory is `held`. A
 * directory without a measurement is deleted just the same: its size is then a lower bound of
 * zero, never a reason to say nothing is deleted.
 */
export function archiveEffect(
  rows: readonly StorageRow[],
  selected: ReadonlySet<string>,
  unlisted: readonly WorkspaceDescriptor[] = [],
): ArchiveEffect {
  const chosen = rows.filter((row) => selected.has(row.workspaceId));
  const kept = rows.filter((row) => !selected.has(row.workspaceId));
  const uses = (row: StorageRow, root: string) =>
    row.reclaimPath === root || within(row.path, root);
  const inside = (root: string) => chosen.filter((row) => uses(row, root));
  const users = (root: string) => [
    ...kept.filter((row) => uses(row, root)).map((row) => row.workspace.name),
    ...unlisted
      .filter((workspace) => within(workspace.workspaceDirectory, root))
      .map((workspace) => workspace.name),
  ];
  const roots = [...new Set(chosen.flatMap((row) => row.reclaimPath ?? []))];
  const held = roots
    .map((root): HeldDirectory => ({ path: root, rows: inside(root), users: users(root) }))
    .filter((directory) => directory.users.length > 0);
  const emptied = roots.filter((root) => !held.some((directory) => directory.path === root));
  const deleted = emptied
    .filter((root) => !emptied.some((other) => other !== root && within(root, other)))
    .map((root): DeletedDirectory => {
      const own = rows.filter((row) => row.path === root);
      const measured = own.find((row) => row.bytes !== null);
      const missing = own.some((row) => row.status === "missing");
      // Without a row for the directory itself, the rows inside it are all that is known of it.
      let size: Measure = { ...sum(outermost(inside(root))), exact: false };
      if (missing) size = { bytes: 0, exact: true };
      else if (measured) size = sum([measured]);
      return {
        path: root,
        size,
        rows: inside(root),
        wholeFolder: inside(root).some((row) => inWholeFolder(row, root)),
        repositories: inside(root).filter(
          (row) => row.workspace.workspaceKind === "local_checkout",
        ),
        missing,
      };
    });
  return {
    deleted,
    held,
    freed: {
      bytes: deleted.reduce((total, directory) => total + directory.size.bytes, 0),
      exact: deleted.every((directory) => directory.size.exact),
    },
  };
}

/**
 * Whether archiving `row` while `other` stays would leave `row`'s directory on disk for good:
 * `other` is in the directory without owning it, so the host keeps it now and no later archive
 * deletes it.
 */
export function strands(row: StorageRow, other: StorageRow): boolean {
  return (
    row.reclaimPath !== null &&
    other.reclaimPath !== row.reclaimPath &&
    within(other.path, row.reclaimPath)
  );
}

/**
 * The order in which to archive `rows` so that the host deletes what {@link archiveEffect}
 * announces. Each archive deletes a directory only if no other Workspace is left in it, and only
 * for a Workspace that owns one. A Workspace that owns nothing therefore goes first: archived
 * after the worktree around it, it would have kept that worktree on disk for good.
 */
export function archiveOrder(rows: readonly StorageRow[]): StorageRow[] {
  return [
    ...rows.filter((row) => row.reclaimPath === null),
    ...rows.filter((row) => row.reclaimPath !== null),
  ];
}

/** Whether the Workspace's checkout has changes that exist nowhere else: they are not committed. */
export function hasUncommittedChanges(workspace: WorkspaceDescriptor): boolean {
  return (
    buildWorktreeArchiveRiskReasons({
      isDirty: workspace.gitRuntime?.isDirty ?? null,
      diffStat: workspace.diffStat,
    }).length > 0
  );
}

/**
 * Aggregate physical, logical, deduplication savings, and reclaimable space across all LayerFS
 * Stores reported by the host. Returns `null` when no LayerFS Stores exist.
 */
export function summarizeLayerFsStores(
  stores: readonly WorkspaceStorageLayerFsStore[],
  rows: readonly StorageRow[] = [],
): LayerFsSummary | null {
  if (stores.length === 0) return null;
  let storeLogicalBytes = 0;
  let physicalBytes = 0;
  let storedBytes = 0;
  let reusableBytes = 0;
  let mountedWorkspaces = 0;
  let needsCompact = false;
  for (const store of stores) {
    storeLogicalBytes += store.logicalBytes;
    physicalBytes += store.physicalBytes;
    storedBytes += store.storedBytes;
    reusableBytes += store.reusableBytes;
    mountedWorkspaces += store.mountedWorkspaces;
    if (store.needsCompact || store.reusableBytes > 0) needsCompact = true;
  }
  const uniqueLayerFsRows = new Map<string, number>();
  for (const row of rows) {
    if (row.layerfsStore !== null && row.bytes !== null && !uniqueLayerFsRows.has(row.path)) {
      uniqueLayerFsRows.set(row.path, row.bytes);
    }
  }
  const rowLogicalBytes = [...uniqueLayerFsRows.values()].reduce((acc, value) => acc + value, 0);
  const logicalBytes = Math.max(storeLogicalBytes, rowLogicalBytes);
  const savedBytes = Math.max(0, logicalBytes - physicalBytes);
  const savedPercent = logicalBytes > 0 ? Math.round((savedBytes / logicalBytes) * 100) : null;
  return {
    stores,
    logicalBytes,
    physicalBytes,
    storedBytes,
    savedBytes,
    savedPercent,
    reusableBytes,
    mountedWorkspaces,
    needsCompact,
  };
}
