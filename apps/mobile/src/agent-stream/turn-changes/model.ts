import { describeToolCall } from "@/tool-calls/detail-level/grouping";
import {
  overviewEditLineCounts,
  stripTruncationMarker,
} from "@/tool-calls/detail-level/overview/model";
import type { StreamItem, ToolCallItem } from "@/types/stream";
import { continuesResponse } from "@/types/turn-membership";

/** A file the turn created or overwrote with `write`, or changed with `edit`. */
export type TurnFileChangeKind = "added" | "edited";

export interface TurnFileChange {
  filePath: string;
  /** First call on this path, used to locate its response even after older history loads. */
  anchorCallId: string;
  /** How the turn first touched the file. */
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

const fileChangeByCall = new WeakMap<ToolCallItem, TurnFileChange | null>();

function countContentLines(rawContent: string | undefined): number {
  const content = rawContent && stripTruncationMarker(rawContent);
  if (!content) {
    return 0;
  }
  const lines = content.split("\n").length;
  return content.endsWith("\n") ? lines - 1 : lines;
}

function computeFileChange(call: ToolCallItem): TurnFileChange | null {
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
      filePath,
      anchorCallId: call.id,
      kind: "added",
      additions: countContentLines(detail.content),
      deletions: 0,
    };
  }
  // An edit whose lines cannot be counted still changed the file.
  const counts = overviewEditLineCounts(detail);
  return {
    filePath,
    anchorCallId: call.id,
    kind: "edited",
    additions: counts?.additions ?? 0,
    deletions: counts?.deletions ?? 0,
  };
}

/** One tool call's file change, or null when the call changed no file. Cached per call revision. */
export function readToolCallFileChange(call: ToolCallItem): TurnFileChange | null {
  const cached = fileChangeByCall.get(call);
  if (cached !== undefined) {
    return cached;
  }
  const change = computeFileChange(call);
  fileChangeByCall.set(call, change);
  return change;
}

const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:[\\/]/;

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
  if (root && !path.startsWith("/") && !WINDOWS_DRIVE_PATTERN.test(path)) {
    return `${root}/${path}`;
  }
  return path;
}

/**
 * Merges the turn's own edit and write calls by file, in first-touch order. A write replaces the
 * file's counts with its own line count, so a file written twice counts once; an edit to a file
 * the turn created nets into its added lines. Git is not consulted, so working-tree changes made
 * outside the turn never appear here.
 */
export function summarizeTurnChanges(
  key: string,
  calls: readonly ToolCallItem[],
  cwd?: string,
): TurnChanges | null {
  const byPath = new Map<string, TurnFileChange>();
  for (const call of calls) {
    const change = readToolCallFileChange(call);
    if (!change) {
      continue;
    }
    const filePath = normalizeChangedFilePath(change.filePath, cwd);
    const existing = byPath.get(filePath);
    if (!existing) {
      byPath.set(filePath, { ...change, filePath });
    } else if (change.kind === "added") {
      byPath.set(filePath, { ...existing, additions: change.additions, deletions: 0 });
    } else if (existing.kind === "added") {
      byPath.set(filePath, {
        ...existing,
        additions: Math.max(0, existing.additions + change.additions - change.deletions),
        deletions: 0,
      });
    } else {
      byPath.set(filePath, {
        ...existing,
        additions: existing.additions + change.additions,
        deletions: existing.deletions + change.deletions,
      });
    }
  }
  if (byPath.size === 0) {
    return null;
  }
  const files = [...byPath.values()];
  return {
    key,
    files,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
  };
}

interface ResponseSegment {
  key: string;
  calls: ToolCallItem[];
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
      ? { ...start.open, calls: [...start.open.calls], messageIds: [...start.open.messageIds] }
      : start.open;
  let lastItem = start.lastItem;
  for (const item of items) {
    if (!open || !continuesResponse(lastItem, item)) {
      if (open) {
        closed.push(open);
      }
      open = { key: item.id, calls: [], messageIds: [] };
    }
    if (item.kind === "tool_call" && readToolCallFileChange(item)) {
      open.calls.push(item);
    } else if (item.kind === "assistant_message") {
      open.messageIds.push(item.id);
    }
    lastItem = item;
  }
  return { closed, open, lastItem };
}

function sameCalls(left: readonly ToolCallItem[], right: readonly ToolCallItem[]): boolean {
  return left.length === right.length && left.every((call, index) => call === right[index]);
}

interface CachedChanges {
  calls: readonly ToolCallItem[];
  cwd: string | undefined;
  changes: TurnChanges | null;
}

const EMPTY_INDEX: TurnChangesIndex = { get: () => null, latest: null };

/**
 * Indexes each response's file changes by its assistant message ids. The retained tail is scanned
 * only when its array changes; each streamed delta rescans the small head on top of the tail's
 * trailing response. A response whose calls are unchanged keeps its `TurnChanges` object, so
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
      previous && previous.cwd === cwd && sameCalls(previous.calls, segment.calls)
        ? previous
        : {
            calls: segment.calls,
            cwd,
            changes: summarizeTurnChanges(segment.key, segment.calls, cwd),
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
