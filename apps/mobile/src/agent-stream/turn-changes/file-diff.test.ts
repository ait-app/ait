import type { ToolCallDetail } from "@ait/protocol/agent-types";
import { describe, expect, it } from "vitest";
import type { ToolCallItem } from "@/types/stream";
import { buildSnapshotDiff, buildTurnFileDiff, selectTurnFileCalls } from "./file-diff";

const path = "/tmp/release.yml";
const timestamp = new Date(0);
function call(
  id: string,
  detail: ToolCallDetail,
  status: "failed" | "completed" = "completed",
): ToolCallItem {
  return {
    kind: "tool_call",
    id,
    timestamp,
    payload: {
      source: "agent",
      data: { provider: "codex", callId: id, name: detail.type, status, error: null, detail },
    },
  };
}
const write = (id: string, content: string) => call(id, { type: "write", filePath: path, content });
const edit = (id: string, oldString: string, newString: string) =>
  call(id, { type: "edit", filePath: path, oldString, newString });
function diff(...calls: ToolCallItem[]) {
  return buildTurnFileDiff(calls)!;
}

describe("buildTurnFileDiff", () => {
  it("excludes edits from another native turn without a visible prompt", () => {
    const first = { ...write("first", "a"), turnId: "one" };
    const second = { ...write("second", "b"), turnId: "two" };
    expect(selectTurnFileCalls([first, second], path, "first")).toEqual([first]);
  });

  it("shows only the selected turn and file (not later overwrites or failed calls)", () => {
    const calls = selectTurnFileCalls(
      [
        write("w", "old: value\n"),
        call("other", { type: "write", filePath: "/tmp/other", content: "other" }),
        call("failed", { type: "write", filePath: path, content: "failed" }, "failed"),
        { kind: "user_message", id: "next", timestamp, text: "next" },
        write("later", "later"),
      ],
      path,
      "w",
    );
    const result = buildTurnFileDiff(calls);
    expect(result).toMatchObject({
      path,
      isNew: true,
      additions: 1,
      deletions: 0,
      hunks: [
        {
          oldStart: 0,
          oldCount: 0,
          newStart: 1,
          newCount: 1,
          lines: [{ type: "header" }, { type: "add", content: "old: value" }],
        },
      ],
    });
    expect(buildTurnFileDiff(selectTurnFileCalls([], path, "unloaded"))).toBeNull();
  });

  it("uses the latest write, folds exact edits and keeps ambiguous edits as patches", () => {
    const result = diff(
      write("w1", "earlier"),
      write("w2", "a\na\nb\n"),
      edit("e1", "b", "$&"),
      edit("e2", "a", "c"),
    );
    expect(result.hunks.map((h) => h.lines.slice(1).map((l) => [l.type, l.content]))).toEqual([
      [
        ["add", "a"],
        ["add", "a"],
        ["add", "$&"],
      ],
      [
        ["remove", "a"],
        ["add", "c"],
      ],
    ]);
    expect(result).toMatchObject({ additions: 3, deletions: 0 });
  });

  it.each([
    ["@@ -17,1 +17,1 @@\n-old\n+new\n", 17],
    ["--- a.yml\n+++ a.yml\n@@ -3 +3 @@\n-old\n+new\n\\ No newline at end of file\n", 3],
    ["@@ @@\n-old\n+new\n", 1],
    ["-1|old\n+1|new\n[Truncated; full output remains in OMP.]", 1],
  ])("renders the reported patch rather than stale old/new text: %s", (patch, start) => {
    const result = diff(
      call("edit", {
        type: "edit",
        filePath: path,
        unifiedDiff: patch,
        oldString: "stale",
        newString: "stale",
      }),
    );
    expect(result.hunks).toHaveLength(1);
    expect(result.hunks[0]).toMatchObject({
      oldStart: start,
      newStart: start,
      oldCount: 1,
      newCount: 1,
    });
    expect(result.hunks[0].lines.slice(1, 3)).toMatchObject([
      { type: "remove", content: "old" },
      { type: "add", content: "new" },
    ]);
    expect(result).toMatchObject({ additions: 1, deletions: 1 });
  });

  it("retains multiple hunks and the real line numbers", () => {
    const result = diff(
      call("pi", {
        type: "edit",
        filePath: path,
        unifiedDiff: "@@ -3 +3 @@\n-a\n+b\n@@ -11 +11 @@\n-c\n+d",
      }),
    );
    expect(result.hunks.map((h) => h.oldStart)).toEqual([3, 11]);
  });

  it("shows a whole-file pair as the changed lines with nearby context", () => {
    const prefix = "unchanged\n".repeat(3000);
    const result = diff(edit("whole", prefix + "old\n", prefix + "new\n"));
    expect(result.hunks[0]).toMatchObject({ oldStart: 2998, oldCount: 4, newCount: 4 });
    expect(result).toMatchObject({ additions: 1, deletions: 1 });
  });

  it("still shows a file the turn added and then deleted with a patch", () => {
    const result = diff(
      write("w", "one\ntwo\n"),
      call("gone", { type: "edit", filePath: path, unifiedDiff: "@@ -1,2 +0,0 @@\n-one\n-two\n" }),
    );
    expect(result).toMatchObject({ isNew: true, additions: 0, deletions: 0 });
    expect(result.hunks).toHaveLength(2);
  });

  it("keeps path-only edits unavailable rather than synthesizing file contents", () => {
    expect(diff(call("unknown", { type: "edit", filePath: path })).hunks).toEqual([]);
  });

  it.each([
    "[Output truncated; full output remains in the native transcript.]",
    "[Truncated; full output remains in OMP.]",
  ])("does not treat preview marker %s as written code", (marker) => {
    const result = diff(write("w", `part\n${marker}`));
    expect(result.additions).toBe(1);
    expect(result.hunks[0].lines.slice(1)).toMatchObject([{ type: "add", content: "part" }]);
  });
});

it("opens the selected snapshot's deletion after the file has gone", () => {
  const file = buildSnapshotDiff(
    {
      kind: "plugin",
      id: "ait/s",
      pluginId: "ait",
      pluginItemId: "s",
      itemKind: "turn-changes",
      version: 1,
      timestamp,
      data: {
        files: [
          {
            path: "release.yml",
            added: false,
            deleted: true,
            additions: 0,
            deletions: 1,
            patch: "@@ -1 +0,0 @@\n-old\n",
          },
        ],
      },
    },
    path,
    "/tmp",
  );
  expect(file).toMatchObject({ isDeleted: true, isNew: false, deletions: 1 });
  expect(file?.hunks[0].lines[1]).toMatchObject({ type: "remove", content: "old" });
});
