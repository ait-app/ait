import type { ParsedDiffFile } from "@ait/protocol/messages";
import { buildSplitDiffRows, type SplitDiffDisplayLine } from "@/utils/diff-layout";

export const CONTEXT_LINES = 20;
export type Direction = "up" | "down" | "all";
export interface Reveal {
  up: number;
  down: number;
}
export type Revealed = Record<number, Reveal>;
export function reveal(previous: Revealed, index: number, direction: Direction): Revealed {
  const value = previous[index] ?? { up: 0, down: 0 };
  return {
    ...previous,
    [index]:
      direction === "all"
        ? { up: Infinity, down: 0 }
        : { ...value, [direction]: value[direction] + CONTEXT_LINES },
  };
}
export function splitSource(source: string) {
  const lines = source.split(/\r?\n/, 100_002);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}
export type DiffRow =
  | {
      kind: "gap";
      index: number;
      count: number | null;
      header: string;
      oldStart: number;
      newStart: number;
    }
  | {
      kind: "line";
      changed?: [number, number, number];
      left: SplitDiffDisplayLine | null;
      right: SplitDiffDisplayLine | null;
    };

export type Gap = Extract<DiffRow, { kind: "gap" }>;

/** Down continues from the preceding hunk. Up reveals lines before the next hunk. */
export function gapDirections({
  count,
  index,
  header,
}: Pick<Gap, "count" | "index" | "header">): Direction[] {
  if (count === 0) return [];
  if (!header) return ["down"];
  if (index === 0) return ["up"];
  if (count !== null && count <= CONTEXT_LINES) return ["all"];
  return ["down", "up"];
}

/** Locate an annotation even when the hunk above it changed the line offset. */
export function containsHiddenLine(row: DiffRow | undefined, line: number, side?: string) {
  if (row?.kind !== "gap") return false;
  const offset = line - (side === "LEFT" ? row.oldStart : row.newStart);
  return offset >= 0 && (row.count === null || offset < row.count);
}

function contextLine(line: string, num: number, side: "old" | "new"): SplitDiffDisplayLine {
  return {
    content: line,
    type: "context",
    lineNumber: num,
    reviewTarget: null,
    side,
    hunkIndex: -1,
    lineIndex: num,
  };
}

/** All positions are one-based. Empty hunk ranges name the line preceding the change. */
export function diffRows(
  file: ParsedDiffFile,
  options: {
    source?: string[];
    expanded: Revealed;
    all: boolean;
    split: boolean;
    hideWhitespace: boolean;
  },
): DiffRow[] {
  const rows: DiffRow[] = [];
  const { source, expanded, all, split, hideWhitespace } = options;
  let old = 1,
    next = 1;
  const gap = (index: number, end: number | undefined, header: string) => {
    if (end === undefined) {
      rows.push({ kind: "gap", count: null, index, header, oldStart: old, newStart: next });
      return;
    }
    const length = Math.max(0, (source ? Math.min(end, source.length + 1) : end) - next);
    const down = source ? Math.min(length, all ? length : (expanded[index]?.down ?? 0)) : 0;
    const up = source ? Math.min(length - down, expanded[index]?.up ?? 0) : 0;
    function add(start: number, stop: number) {
      if (!source) return;
      for (let i = start; i < stop; i++) {
        const content = source[next + i - 1];
        if (content !== undefined)
          rows.push({
            kind: "line",
            left: contextLine(content, old + i, "old"),
            right: contextLine(content, next + i, "new"),
          });
      }
    }
    add(0, down);
    const count = length - down - up;
    if (count > 0 || (header && index === 0 && length === 0))
      rows.push({ kind: "gap", index, count, header, oldStart: old + down, newStart: next + down });
    add(length - up, length);
  };
  const additions: DiffRow[] = [];
  function flush() {
    for (const row of additions) rows.push(row);
    additions.length = 0;
  }
  for (const pair of buildSplitDiffRows(file)) {
    if (pair.kind === "header") {
      flush();
      const h = file.hunks[pair.hunkIndex];
      const start = h.newStart + (h.newCount === 0 ? 1 : 0);
      gap(pair.hunkIndex, start, pair.content);
      old = h.oldStart + h.oldCount + (h.oldCount === 0 ? 1 : 0);
      next = start + h.newCount;
      continue;
    }
    const { left, right } = pair;
    if (left?.type === "context") {
      flush();
      rows.push({ kind: "line", left, right });
      continue;
    }
    if (
      hideWhitespace &&
      left &&
      right &&
      left.content.replace(/\s/g, "") === right.content.replace(/\s/g, "")
    ) {
      flush();
      rows.push({
        kind: "line",
        left: { ...left, type: "context" },
        right: { ...right, type: "context" },
      });
      continue;
    }
    const changed = left && right ? changedSpan(left.content, right.content) : undefined;
    if (split) rows.push({ kind: "line", left, right, changed });
    else {
      if (left) rows.push({ kind: "line", left, right: null, changed });
      if (right) additions.push({ kind: "line", left: null, right, changed });
    }
  }
  flush();
  if (!file.isDeleted && !file.isNew && (!file.status || file.status === "ok") && file.hunks.length)
    gap(file.hunks.length, source ? source.length + 1 : undefined, "");
  return rows;
}

export function changedSpan(left: string, right: string): [number, number, number] {
  let prefix = 0,
    suffix = 0;
  const shorter = Math.min(left.length, right.length);
  while (prefix < shorter && left[prefix] === right[prefix]) prefix++;
  while (suffix < shorter - prefix && left.at(-suffix - 1) === right.at(-suffix - 1)) suffix++;
  // Keep both UTF-16 code units of a changed character in the same text span.
  if (prefix > 0 && /[\uD800-\uDBFF]/.test(left[prefix - 1])) prefix--;
  if (suffix > 0 && /[\uDC00-\uDFFF]/.test(left[left.length - suffix])) suffix--;
  return [prefix, left.length - suffix, right.length - suffix];
}
