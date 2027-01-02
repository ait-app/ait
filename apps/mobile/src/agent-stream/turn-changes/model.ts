import type { TurnCheckpoint } from "@ait/protocol/workspace-turn";
import { describeToolCall } from "@/tool-calls/detail-level/grouping";
import {
  overviewEditLineCounts,
  stripTruncationMarker,
} from "@/tool-calls/detail-level/overview/model";
import type { StreamItem, ToolCallItem } from "@/types/stream";
import { continuesResponse } from "@/types/turn-membership";
import { parseUnifiedDiff } from "@/utils/tool-call-parsers";
import { resolveWorkspaceFilePaths } from "@/workspace/file-open";
import { isTurnSnapshot, readTurnSnapshot, type TurnSnapshot } from "./snapshot";
import { changesShellDirectory, parseShellRemovals, type ShellRemoval } from "./shell-removals";

/** Net checkout status, or the first tool action when only an estimate is available. */
export type TurnFileChangeKind = "added" | "edited" | "deleted";

export interface TurnFileChange {
  filePath: string;
  /** Timeline id of the recorded snapshot or the first call on this path. */
  anchorCallId: string;
  kind: TurnFileChangeKind;
  additions: number;
  deletions: number;
}

export interface TurnChanges {
  /** Identity of the response: the id of its first timeline item. */
  key: string;
  files: readonly TurnFileChange[];
  additions: number;
  deletions: number;
  /** Every file of the checkout as the turn left it, on hosts that save them. */
  checkpoint?: TurnCheckpoint;
}

export interface TurnChangesIndex {
  /** Changes of the response that owns this assistant message id. */
  get(messageId: string): TurnChanges | null;
  /** Changes of the latest response, which is the in-flight one while a turn runs. */
  latest: TurnChanges | null;
}

const IGNORED_PATH_PREFIX = "proc://";
/** Older daemons stored this display label in place of the actual changed paths. */
const MULTIPLE_FILES_LABEL = "Multiple files";

/** What one tool call may have done to the files the turn changed. */
type FileEffect =
  | {
      type: "change";
      change: TurnFileChange;
      /** For a patch that removes a whole file: how many lines the file had. */
      removedFileLines: number | null;
    }
  | ShellEffect;

interface ShellEffect {
  type: "shell";
  command: string;
  /** Paths the command removed; absolute when the call names its directory. */
  removals: readonly ShellRemoval[];
  /** The command may leave later commands of the same shell in another directory. */
  movesShell: boolean;
}

const fileEffectByCall = new WeakMap<ToolCallItem, FileEffect | null>();

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function countContentLines(rawContent: string | undefined): number {
  const content = rawContent && stripTruncationMarker(rawContent);
  if (!content) {
    return 0;
  }
  const lines = content.split("\n").length;
  return content.endsWith("\n") ? lines - 1 : lines;
}

const FILE_REMOVAL_HEADER_PATTERN = /^@@ -1,(\d+) \+0,0 @@/;

/**
 * The line count of the file a patch removes, or null for any other patch. A file deletion
 * arrives as one hunk that removes every line from the first (see `deletion_diff` in
 * provider-native `tool_detail.rs`); the caller compares the count with the file it knows, since
 * a hunk that removes only some lines can carry the same header. An edit that leaves the file
 * empty reads the same as its removal.
 */
function removedFileLineCount(unifiedDiff: string | undefined): number | null {
  // The final newline of a patch would otherwise read as an empty context line.
  const [header, ...lines] = parseUnifiedDiff(
    unifiedDiff && stripTruncationMarker(unifiedDiff).replace(/\r?\n$/, ""),
  );
  const count =
    header?.type === "header" ? Number(FILE_REMOVAL_HEADER_PATTERN.exec(header.content)?.[1]) : 0;
  return count > 0 && lines.every((line) => line.type === "remove") ? count : null;
}

/**
 * Whether `rm` may have asked before removing and got no answer, which removes nothing and still
 * succeeds: the user's shell can alias `rm` to `rm -i`. The question names the file, so output
 * that does not is proof enough; shortened output is not.
 */
function mayHaveAsked(output: string, removal: ShellRemoval): boolean {
  return (
    !removal.forced &&
    (stripTruncationMarker(output) !== output ||
      (/[?？]/.test(output) && output.includes(baseName(removal.path))))
  );
}

function computeShellEffect(call: ToolCallItem): ShellEffect | null {
  const { detail, status } = describeToolCall(call);
  if (detail.type !== "shell") {
    return null;
  }
  const { command, cwd, output = "" } = detail;
  // Only a command that finished without an error is known to have run to its end.
  const finished = status === "completed" && (detail.exitCode ?? 0) === 0;
  const removals = finished
    ? parseShellRemovals(command).filter((removal) => !mayHaveAsked(output, removal))
    : [];
  return {
    type: "shell",
    command,
    removals: cwd
      ? removals.map((it) => ({ ...it, path: normalizeChangedFilePath(it.path, cwd) }))
      : removals,
    movesShell: !cwd && changesShellDirectory(command),
  };
}

function computeFileChange(call: ToolCallItem): FileEffect | null {
  const { detail, status } = describeToolCall(call);
  if (status === "failed" || status === "canceled") {
    return null;
  }
  if (detail.type !== "edit" && detail.type !== "write") {
    return null;
  }
  const filePath = detail.filePath.trim();
  if (!filePath || filePath.startsWith(IGNORED_PATH_PREFIX) || filePath === MULTIPLE_FILES_LABEL) {
    return null;
  }
  if (detail.type === "write") {
    return {
      type: "change",
      change: {
        filePath,
        anchorCallId: call.id,
        kind: "added",
        additions: countContentLines(detail.content),
        deletions: 0,
      },
      removedFileLines: null,
    };
  }
  // An edit whose lines cannot be counted still changed the file.
  const counts = overviewEditLineCounts(detail);
  return {
    type: "change",
    change: {
      filePath,
      anchorCallId: call.id,
      kind: "edited",
      additions: counts?.additions ?? 0,
      deletions: counts?.deletions ?? 0,
    },
    removedFileLines: removedFileLineCount(detail.unifiedDiff),
  };
}

/** One tool call's effect on the turn's files, or null when it has none. Cached per call revision. */
function readFileEffect(call: ToolCallItem): FileEffect | null {
  let effect = fileEffectByCall.get(call);
  if (effect === undefined) {
    effect = computeFileChange(call) ?? computeShellEffect(call);
    fileEffectByCall.set(call, effect);
  }
  return effect;
}

/** One tool call's file change, or null when the call changed no file. */
export function readToolCallFileChange(call: ToolCallItem): TurnFileChange | null {
  const effect = readFileEffect(call);
  return effect?.type === "change" ? effect.change : null;
}

function readFileEffects(calls: readonly ToolCallItem[]): FileEffect[] {
  return calls.flatMap((call) => readFileEffect(call) ?? []);
}

/**
 * Whether two effects lead to the same summary. A shell call is a new item for every piece of
 * output it streams, so its effect is compared by what it says rather than by identity.
 */
function isSameEffect(left: FileEffect, right: FileEffect): boolean {
  if (left === right || left.type !== "shell" || right.type !== "shell") {
    return left === right;
  }
  return (
    left.command === right.command &&
    left.movesShell === right.movesShell &&
    left.removals.length === right.removals.length &&
    left.removals.every((removal, index) => {
      const other = right.removals[index];
      return removal.path === other.path && removal.recursive === other.recursive;
    })
  );
}

const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:[\\/]/;

function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || WINDOWS_DRIVE_PATTERN.test(path);
}

/**
 * The key a file is merged under: no leading `./`, no repeated slashes, and a relative path
 * resolved against the agent's working directory when that is known.
 */
export function normalizeChangedFilePath(filePath: string, cwd?: string): string {
  let path = filePath.replace(/\/{2,}/g, "/");
  while (path.startsWith("./")) {
    path = path.slice(2);
  }
  const root = cwd
    ?.trim()
    .replace(/\/{2,}/g, "/")
    .replace(/\/+$/, "");
  if (root && !isAbsolutePath(path)) {
    return `${root}/${path}`;
  }
  return path;
}

/** A file's change so far with a later change of the same file folded in. */
function mergeFileChange(merged: TurnFileChange, change: TurnFileChange): TurnFileChange {
  if (change.kind === "added") {
    return { ...merged, additions: change.additions, deletions: 0 };
  }
  if (merged.kind === "added") {
    return {
      ...merged,
      additions: Math.max(0, merged.additions + change.additions - change.deletions),
      deletions: 0,
    };
  }
  return {
    ...merged,
    additions: merged.additions + change.additions,
    deletions: merged.deletions + change.deletions,
  };
}

interface TrackedFile {
  change: TurnFileChange;
  /**
   * Set when the turn added the file and then removed it, so it did not change the file in the
   * end: the names of the file and of the removed directories above it. Added means first touched
   * by a `write`, as on the card: an adapter that cannot tell an overwrite from a new file
   * reports both as a write.
   */
  removedNames: readonly string[] | null;
}

function isRemovedBy(filePath: string, { path, recursive }: ShellRemoval): boolean {
  return filePath === path || (recursive && filePath.startsWith(`${path}/`));
}

/**
 * Applies a shell call to the files tracked so far. A command that names a removed file again, or
 * the removed directory it was in, may have put it back (`mv new old`, `mv out_tmp out`), so the
 * file is listed again; then the files the command removed are marked. Only a file the turn added
 * can be marked: removing a file that was there before the turn is a change. `resolve` returns
 * null for a path whose directory is not known. A program that puts a removed file back without
 * naming it goes unnoticed.
 */
function applyShellEffect(
  files: Iterable<TrackedFile>,
  effect: ShellEffect,
  resolve: (path: string) => string | null,
) {
  const removals = effect.removals.flatMap((removal) => {
    const path = resolve(removal.path);
    return path === null ? [] : [{ ...removal, path }];
  });
  for (const file of files) {
    const { filePath, kind } = file.change;
    if (file.removedNames?.some((name) => effect.command.includes(name))) {
      file.removedNames = null;
    }
    const removal = kind === "added" && removals.find((it) => isRemovedBy(filePath, it));
    if (removal) {
      file.removedNames = filePath.slice(removal.path.lastIndexOf("/") + 1).split("/");
    }
  }
}

/**
 * Merges the turn's own edit and write calls by file, in first-touch order. A write replaces the
 * file's counts with its own line count, so a file written twice counts once; an edit to a file
 * the turn created nets into its added lines.
 */
function trackTurnFiles(effects: readonly FileEffect[], cwd: string | undefined): TrackedFile[] {
  const byPath = new Map<string, TrackedFile>();
  // A shell that keeps its directory between calls is taken to start in the agent's directory.
  let shellMoved = false;
  for (const effect of effects) {
    if (effect.type === "shell") {
      applyShellEffect(byPath.values(), effect, (path) =>
        shellMoved && !isAbsolutePath(path) ? null : normalizeChangedFilePath(path, cwd),
      );
      shellMoved ||= effect.movesShell;
      continue;
    }
    const filePath = normalizeChangedFilePath(effect.change.filePath, cwd);
    const existing = byPath.get(filePath);
    if (!existing || existing.removedNames) {
      byPath.set(filePath, { change: { ...effect.change, filePath }, removedNames: null });
    } else {
      // A patch that removes as many lines as an added file has removes the file.
      const isRemoval =
        existing.change.kind === "added" && effect.removedFileLines === existing.change.additions;
      existing.removedNames = isRemoval ? [baseName(filePath)] : null;
      existing.change = mergeFileChange(existing.change, effect.change);
    }
  }
  return [...byPath.values()];
}

/** The change these calls made to the first file they touch, also when they removed it again. */
export function summarizeTurnFile(
  calls: readonly ToolCallItem[],
  cwd?: string,
): TurnFileChange | null {
  return trackTurnFiles(readFileEffects(calls), cwd)[0]?.change ?? null;
}

/** A complete checkout observation supersedes tool estimates only inside that checkout. */
function summarizeFileEffects(
  key: string,
  effects: readonly FileEffect[],
  cwd: string | undefined,
  snapshot?: TurnSnapshot,
): TurnChanges | null {
  const files: TurnFileChange[] =
    snapshot?.files.map((file) => ({
      filePath: normalizeChangedFilePath(file.path, cwd),
      anchorCallId: snapshot.anchor,
      kind: file.deleted ? "deleted" : file.added ? "added" : "edited",
      additions: file.additions,
      deletions: file.deletions,
    })) ?? [];
  for (const { change, removedNames } of trackTurnFiles(effects, cwd)) {
    if (removedNames) continue;
    if (
      snapshot &&
      (cwd
        ? resolveWorkspaceFilePaths({ path: change.filePath, workspaceRoot: cwd })?.relativePath
        : !isAbsolutePath(change.filePath))
    ) {
      continue;
    }
    files.push(change);
  }
  if (files.length === 0) {
    return null;
  }
  return {
    key,
    files,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    ...(snapshot?.checkpoint ? { checkpoint: snapshot.checkpoint } : {}),
  };
}

/** The files a turn's calls changed in the end, or null when there are none. */
export function summarizeTurnChanges(
  key: string,
  calls: readonly ToolCallItem[],
  cwd?: string,
): TurnChanges | null {
  return summarizeFileEffects(key, readFileEffects(calls), cwd);
}

interface ResponseSegment {
  snapshot?: TurnSnapshot;
  turnId?: string;
  key: string;
  effects: FileEffect[];
  messageIds: string[];
}

interface SegmentScan {
  closed: ResponseSegment[];
  open: ResponseSegment | null;
  lastItem: StreamItem | null;
}

function scanResponses(
  items: readonly StreamItem[],
  start: { open: ResponseSegment | null; lastItem: StreamItem | null },
): SegmentScan {
  const closed: ResponseSegment[] = [];
  // The starting segment belongs to the cached tail scan, so it is extended on a copy.
  let open =
    start.open && items.length > 0
      ? {
          ...start.open,
          effects: [...start.open.effects],
          messageIds: [...start.open.messageIds],
        }
      : start.open;
  let lastItem = start.lastItem;
  for (const item of items) {
    // Injected prompts can be invisible. A different native turn must not inherit
    // the previous snapshot or overwrite its file list when its own snapshot arrives.
    const turnId = item.kind !== "voice" && !isTurnSnapshot(item) ? item.turnId : undefined;
    if (
      !open ||
      !continuesResponse(lastItem, item) ||
      (turnId && open.turnId && turnId !== open.turnId)
    ) {
      if (open) {
        closed.push(open);
      }
      open = { key: item.id, effects: [], messageIds: [] };
    }
    if (isTurnSnapshot(item)) {
      const snapshot = readTurnSnapshot(item);
      if (snapshot && (!open.turnId || !item.turnId || open.turnId === item.turnId)) {
        open.snapshot = snapshot;
        open.turnId ??= item.turnId;
      }
      continue;
    }
    if (turnId) open.turnId = turnId;
    const effect = item.kind === "tool_call" ? readFileEffect(item) : null;
    if (effect) {
      open.effects.push(effect);
    } else if (item.kind === "assistant_message") {
      open.messageIds.push(item.id);
    }
    lastItem = item;
  }
  return { closed, open, lastItem };
}

function sameEffects(left: readonly FileEffect[], right: readonly FileEffect[]): boolean {
  return (
    left.length === right.length &&
    left.every((effect, index) => isSameEffect(effect, right[index]))
  );
}

interface CachedChanges {
  snapshot?: TurnSnapshot;
  effects: readonly FileEffect[];
  cwd: string | undefined;
  changes: TurnChanges | null;
}

const EMPTY_INDEX: TurnChangesIndex = { get: () => null, latest: null };

/**
 * Indexes each response's file changes by its assistant message ids. The retained tail is scanned
 * only when its array changes; each streamed delta rescans the small head on top of the tail's
 * trailing response. A response whose effects are unchanged keeps its `TurnChanges` object, so
 * memoised footers skip rendering.
 */
export function createTurnChangesIndexer() {
  let cache = new Map<string, CachedChanges>();
  let scannedTail: readonly StreamItem[] | null = null;
  let scannedCwd: string | undefined;
  let tailScan: SegmentScan = { closed: [], open: null, lastItem: null };
  let tailMessages = new Map<string, TurnChanges>();

  function resolve(
    segment: ResponseSegment,
    next: Map<string, CachedChanges>,
    cwd: string | undefined,
  ): TurnChanges | null {
    const previous = cache.get(segment.key);
    const entry =
      previous &&
      previous.snapshot === segment.snapshot &&
      previous.cwd === cwd &&
      sameEffects(previous.effects, segment.effects)
        ? previous
        : {
            snapshot: segment.snapshot,
            effects: segment.effects,
            cwd,
            changes: summarizeFileEffects(segment.key, segment.effects, cwd, segment.snapshot),
          };
    next.set(segment.key, entry);
    return entry.changes;
  }

  return (input: {
    tail: readonly StreamItem[];
    head: readonly StreamItem[];
    cwd?: string;
  }): TurnChangesIndex => {
    const next = new Map<string, CachedChanges>();
    if (input.tail !== scannedTail || input.cwd !== scannedCwd) {
      scannedTail = input.tail;
      scannedCwd = input.cwd;
      tailScan = scanResponses(input.tail, { open: null, lastItem: null });
      tailMessages = new Map();
      for (const segment of tailScan.closed) {
        const changes = resolve(segment, next, input.cwd);
        if (changes) {
          for (const messageId of segment.messageIds) {
            tailMessages.set(messageId, changes);
          }
        }
      }
    } else {
      for (const segment of tailScan.closed) {
        const previous = cache.get(segment.key);
        if (previous) {
          next.set(segment.key, previous);
        }
      }
    }

    const headScan = scanResponses(input.head, tailScan);
    const liveMessages = new Map<string, TurnChanges>();
    let latest: TurnChanges | null = null;
    for (const segment of headScan.open ? [...headScan.closed, headScan.open] : headScan.closed) {
      latest = resolve(segment, next, input.cwd);
      if (latest) {
        for (const messageId of segment.messageIds) {
          liveMessages.set(messageId, latest);
        }
      }
    }
    cache = next;
    if (!latest && liveMessages.size === 0 && tailMessages.size === 0) {
      return EMPTY_INDEX;
    }
    const messages = tailMessages;
    return {
      get: (messageId) => liveMessages.get(messageId) ?? messages.get(messageId) ?? null,
      latest,
    };
  };
}
