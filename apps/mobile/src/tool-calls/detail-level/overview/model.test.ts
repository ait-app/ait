import { describe, expect, it } from "vitest";
import { buildLineDiff } from "@/utils/tool-call-parsers";
import { overviewEditLineCounts } from "./model";

const MARKER = "\n[Output truncated; full output remains in the native transcript.]";

describe("overviewEditLineCounts", () => {
  it("counts the added and removed lines of a reported unified diff", () => {
    const unifiedDiff = [
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1,3 +1,3 @@",
      " keep",
      "-old",
      "+new",
      "+newer",
      " keep",
    ].join("\n");

    expect(overviewEditLineCounts({ type: "edit", filePath: "a.ts", unifiedDiff })).toEqual({
      additions: 2,
      deletions: 1,
    });
  });

  it("counts old and new text like the expanded diff, with moved blocks as removed and added", () => {
    const oldString = "a\nb\nc\nd\ne\n";
    const newString = "c\nd\ne\na\nb\n";
    const diff = buildLineDiff(oldString, newString);
    const expected = {
      additions: diff.filter((line) => line.type === "add").length,
      deletions: diff.filter((line) => line.type === "remove").length,
    };

    expect(expected).toEqual({ additions: 2, deletions: 2 });
    expect(
      overviewEditLineCounts({ type: "edit", filePath: "a.ts", oldString, newString }),
    ).toEqual(expected);
    // A common prefix and suffix would hide the interleaved lines.
    expect(
      overviewEditLineCounts({
        type: "edit",
        filePath: "a.ts",
        oldString: "x\n1\n2\n3\ny\n",
        newString: "x\n2\n1\n3\ny\n",
      }),
    ).toEqual({ additions: 1, deletions: 1 });
  });

  it("falls back to old and new text when the diff has no changed line", () => {
    expect(
      overviewEditLineCounts({
        type: "edit",
        filePath: "a.ts",
        unifiedDiff: "@@ -1 +1 @@\n same",
        oldString: "a",
        newString: "b",
      }),
    ).toEqual({ additions: 1, deletions: 1 });
  });

  it("does not count the truncation marker line", () => {
    expect(
      overviewEditLineCounts({
        type: "edit",
        filePath: "a.ts",
        oldString: `a${MARKER}`,
        newString: `b\nc${MARKER}`,
      }),
    ).toEqual({ additions: 2, deletions: 1 });
    const unifiedDiff = `@@ -1,2 +1,2 @@\n-a\n-${MARKER.slice(1)}\n+b\n+${MARKER.slice(1)}`;
    expect(overviewEditLineCounts({ type: "edit", filePath: "a.ts", unifiedDiff })).toEqual({
      additions: 1,
      deletions: 1,
    });
  });

  it("falls back to trimming shared ends above the table cap", () => {
    const big = Array.from({ length: 2100 }, (_, i) => `line ${i}`);
    const swapped = [...big];
    [swapped[1049], swapped[1050]] = [swapped[1050], swapped[1049]];
    const counts = overviewEditLineCounts({
      type: "edit",
      filePath: "a.ts",
      oldString: big.join("\n"),
      newString: swapped.join("\n"),
    });

    expect(counts).toEqual({ additions: 2, deletions: 2 });
  });

  it("sets aside the lines old and new text share at either end", () => {
    expect(
      overviewEditLineCounts({
        type: "edit",
        filePath: "a.ts",
        oldString: "first\nold\nlast\n",
        newString: "first\nnew\nnewer\nlast\n",
      }),
    ).toEqual({ additions: 2, deletions: 1 });
    expect(
      overviewEditLineCounts({ type: "edit", filePath: "a.ts", oldString: "", newString: "a\nb" }),
    ).toEqual({ additions: 2, deletions: 0 });
  });

  it("has no figure for an edit without text, an unchanged edit, or another kind of call", () => {
    expect(overviewEditLineCounts({ type: "edit", filePath: "a.ts" })).toBeNull();
    expect(
      overviewEditLineCounts({ type: "edit", filePath: "a.ts", oldString: "a", newString: "a" }),
    ).toBeNull();
    expect(overviewEditLineCounts({ type: "write", filePath: "a.ts", content: "a" })).toBeNull();
  });
});
