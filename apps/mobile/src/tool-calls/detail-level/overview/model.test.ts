import { describe, expect, it } from "vitest";
import { overviewEditLineCounts, overviewStepVerb } from "./model";

describe("overviewStepVerb", () => {
  it("gives the canonical calls a short verb", () => {
    expect(overviewStepVerb("Read", { type: "read", filePath: "a.ts" })).toBe("read");
    expect(overviewStepVerb("Edit", { type: "edit", filePath: "a.ts" })).toBe("edit");
    expect(overviewStepVerb("Write", { type: "write", filePath: "a.ts" })).toBe("write");
    expect(overviewStepVerb("Bash", { type: "shell", command: "ls" })).toBe("run");
    expect(overviewStepVerb("Grep", { type: "search", query: "x" })).toBe("search");
    expect(overviewStepVerb("WebFetch", { type: "fetch", url: "https://a.b" })).toBe("fetch");
  });

  it("leaves other calls and daemon calls to their own name", () => {
    expect(overviewStepVerb("Lint", { type: "unknown", input: null, output: null })).toBeNull();
    expect(overviewStepVerb("ait_agent_list", { type: "shell", command: "ls" })).toBeNull();
  });
});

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
