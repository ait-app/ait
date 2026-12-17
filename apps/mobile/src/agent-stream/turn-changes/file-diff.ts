import type { ParsedDiffFile } from "@ait/protocol/messages";
import { describeToolCall } from "@/tool-calls/detail-level/grouping";
import { stripTruncationMarker } from "@/tool-calls/detail-level/overview/model";
import type { StreamItem, ToolCallItem } from "@/types/stream";
import { continuesResponse } from "@/types/turn-membership";
import { highlightDiffLines, diffLinePrefix } from "@/utils/diff-highlight";
import {
  buildLineDiffFromLines,
  parseUnifiedDiff,
  splitCountedLines,
  type DiffLine,
} from "@/utils/tool-call-parsers";
import { normalizeChangedFilePath, readToolCallFileChange, summarizeTurnFile } from "./model";
import { readTurnSnapshot } from "./snapshot";

type Hunk = ParsedDiffFile["hunks"][number];

function hunk(path: string, lines: DiffLine[], oldStart = 1, newStart = 1, header?: string): Hunk {
  const oldCount = lines.filter((line) => line.type === "remove" || line.type === "context").length;
  const newCount = lines.filter((line) => line.type === "add" || line.type === "context").length;
  return {
    oldStart,
    oldCount,
    newStart,
    newCount,
    lines: [
      {
        type: "header",
        content: header ?? `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
      },
      ...highlightDiffLines(lines, path).map((line) => ({
        type: line.type,
        content: line.content.startsWith(diffLinePrefix(line))
          ? line.content.slice(diffLinePrefix(line).length)
          : line.content,
        tokens: line.tokens,
      })),
    ],
  };
}

function patchHunks(path: string, patch: string): Hunk[] {
  let text = stripTruncationMarker(patch).replace(/\r?\n$/, "");
  // OMP reports numbered lines rather than unified hunk headers.
  if (text.split("\n").every((line) => /^[ +-]\d+\|/.test(line))) {
    text = text.replace(/^([ +-])\d+\|/gm, "$1");
  }
  const hunks: Hunk[] = [];
  let header: string | undefined;
  let lines: DiffLine[] = [];
  function flush() {
    if (!lines.some((line) => line.type === "add" || line.type === "remove")) return;
    const starts = header?.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    hunks.push(
      hunk(
        path,
        lines,
        Number(starts?.[1] ?? 1),
        Number(starts?.[2] ?? 1),
        starts ? header : undefined,
      ),
    );
  }
  for (const line of parseUnifiedDiff(text)) {
    if (line.type === "header" && line.content.startsWith("@@")) {
      flush();
      header = line.content;
      lines = [];
    } else {
      lines.push(line);
    }
  }
  flush();
  return hunks;
}

function snippetHunks(path: string, oldText: string, newText: string): Hunk[] {
  const before = splitCountedLines(stripTruncationMarker(oldText));
  const after = splitCountedLines(stripTruncationMarker(newText));
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  if (start === before.length && start === after.length) return [];
  let end = 0;
  while (
    end < Math.min(before.length, after.length) - start &&
    before.at(-1 - end) === after.at(-1 - end)
  )
    end++;
  // Some providers supply the whole file for a one-line edit. Bound the LCS to the changed region.
  const from = Math.max(0, start - 3);
  const context = (content: string): DiffLine => ({ type: "context", content: ` ${content}` });
  const lines = [
    ...before.slice(from, start).map(context),
    ...buildLineDiffFromLines(
      before.slice(start, before.length - end),
      after.slice(start, after.length - end),
    ),
    ...after.slice(after.length - end, after.length - end + 3).map(context),
  ];
  return [hunk(path, lines, from + 1, from + 1)];
}

function fileHunks(path: string, calls: ToolCallItem[]): Hunk[] {
  let written: string | undefined;
  let canFold = false;
  let hunks: Hunk[] = [];
  for (const call of calls) {
    const { detail } = describeToolCall(call);
    if (detail.type === "write") {
      written = detail.content === undefined ? undefined : stripTruncationMarker(detail.content);
      canFold = written !== undefined && written === detail.content;
      hunks = [];
    } else if (detail.type === "edit") {
      const { oldString, newString, unifiedDiff } = detail;
      if (
        canFold &&
        written !== undefined &&
        !unifiedDiff &&
        oldString &&
        newString !== undefined &&
        stripTruncationMarker(oldString) === oldString &&
        stripTruncationMarker(newString) === newString &&
        written.includes(oldString) &&
        written.indexOf(oldString) === written.lastIndexOf(oldString)
      ) {
        written = written.replace(oldString, () => newString);
        continue;
      }
      // Unknown positions or ambiguous matches: show the reported patches, don't guess a disk state.
      canFold = false;
      let edit = unifiedDiff ? patchHunks(path, unifiedDiff) : [];
      if (!edit.length && oldString !== undefined && newString !== undefined)
        edit = snippetHunks(path, oldString, newString);
      hunks.push(...edit);
    }
  }
  if (written !== undefined) {
    const added = splitCountedLines(written).map(
      (line): DiffLine => ({ type: "add", content: `+${line}` }),
    );
    hunks.unshift(hunk(path, added, 0));
  }
  return hunks;
}

/** Collect the selected file's calls only within the response containing the anchor. */
export function selectTurnFileCalls(
  items: readonly StreamItem[],
  path: string,
  anchorCallId: string,
  cwd?: string,
): ToolCallItem[] {
  const anchor = items.findIndex((item) => item.id === anchorCallId && item.kind === "tool_call");
  if (anchor === -1) return [];
  const source = items[anchor];
  if (source.kind !== "tool_call") return [];
  let start = anchor;
  while (start > 0 && continuesResponse(items[start - 1], items[start])) start--;
  let end = anchor + 1;
  while (end < items.length && continuesResponse(items[end - 1], items[end])) end++;
  return items.slice(start, end).filter((item): item is ToolCallItem => {
    if (item.kind !== "tool_call") return false;
    if (source.turnId && item.turnId && source.turnId !== item.turnId) return false;
    const change = readToolCallFileChange(item);
    return !!change && normalizeChangedFilePath(change.filePath, cwd) === path;
  });
}

/** Reconstruct the recorded diff without consulting the working tree. */
export function buildTurnFileDiff(calls: ToolCallItem[], cwd?: string): ParsedDiffFile | null {
  // A file the turn removed again is off the card, but a diff opened earlier still shows it.
  const change = summarizeTurnFile(calls, cwd);
  if (!change) return null;
  return {
    path: change.filePath,
    isNew: change.kind === "added",
    isDeleted: false,
    additions: change.additions,
    deletions: change.deletions,
    hunks: fileHunks(change.filePath, calls),
  };
}

/** Reopen the precise recorded hunk set, even if the file has since changed or vanished. */
export function buildSnapshotDiff(
  item: StreamItem | undefined,
  path: string,
  cwd?: string,
): ParsedDiffFile | null {
  const snapshot = item && readTurnSnapshot(item);
  const file = snapshot?.files.find((entry) => normalizeChangedFilePath(entry.path, cwd) === path);
  if (!file?.patch) return null;
  return {
    path,
    isNew: file.added,
    isDeleted: file.deleted,
    additions: file.additions,
    deletions: file.deletions,
    hunks: patchHunks(path, file.patch),
  };
}
