import type { ToolCallDetail } from "@ait/protocol/agent-types";
import { describe, expect, it } from "vitest";
import type { StreamItem, ToolCallItem } from "@/types/stream";
import { createTurnChangesIndexer, summarizeTurnChanges } from "./model";

// Edit line counts come from `overviewEditLineCounts` (tool-calls/detail-level/overview/model.ts).

type ToolCallStatus = "running" | "completed" | "failed" | "canceled";

const timestamp = new Date("2026-12-08T10:00:00.000Z");

function call(
  id: string,
  detail: ToolCallDetail,
  status: ToolCallStatus = "completed",
): ToolCallItem {
  return {
    kind: "tool_call",
    id,
    timestamp,
    payload: {
      source: "agent",
      data: { provider: "claude", callId: id, name: detail.type, status, error: null, detail },
    },
  };
}

function edit(
  id: string,
  filePath: string,
  oldString: string,
  newString: string,
  status?: ToolCallStatus,
) {
  return call(id, { type: "edit", filePath, oldString, newString }, status);
}

function write(id: string, filePath: string, content: string, status?: ToolCallStatus) {
  return call(id, { type: "write", filePath, content }, status);
}

function user(id: string): StreamItem {
  return { kind: "user_message", id, text: id, timestamp };
}

function assistant(id: string): StreamItem {
  return { kind: "assistant_message", id, text: id, timestamp };
}

describe("summarizeTurnChanges", () => {
  it("merges repeated changes of one file in first-touch order", () => {
    const changes = summarizeTurnChanges("turn", [
      edit("e1", "/repo/src/a.ts", "one\n", "uno\n"),
      write("w1", "/repo/src/b.ts", "first\nsecond\nthird\n"),
      edit("e2", "/repo/src/a.ts", "two\n", "dos\ntres\n"),
    ]);

    expect(changes).toEqual({
      key: "turn",
      files: [
        {
          filePath: "/repo/src/a.ts",
          anchorCallId: "e1",
          kind: "edited",
          additions: 3,
          deletions: 2,
        },
        {
          filePath: "/repo/src/b.ts",
          anchorCallId: "w1",
          kind: "added",
          additions: 3,
          deletions: 0,
        },
      ],
      additions: 6,
      deletions: 2,
    });
  });

  it("keeps a written file marked as added when the turn edits it afterwards", () => {
    const changes = summarizeTurnChanges("turn", [
      write("w1", "notes.md", "a\nb"),
      edit("e1", "notes.md", "b", "c"),
    ]);

    expect(changes?.files).toEqual([
      { filePath: "notes.md", anchorCallId: "w1", kind: "added", additions: 2, deletions: 0 },
    ]);
    expect(changes).toMatchObject({ additions: 2, deletions: 0 });
  });

  it("counts a file written twice once, by its latest content", () => {
    const changes = summarizeTurnChanges("turn", [
      write("w1", "/repo/a.ts", "1\n2\n3\n"),
      write("w2", "/repo/a.ts", "1\n2\n3\n4\n"),
    ]);

    expect(changes?.files).toEqual([
      { filePath: "/repo/a.ts", anchorCallId: "w1", kind: "added", additions: 4, deletions: 0 },
    ]);
    expect(changes).toMatchObject({ additions: 4, deletions: 0 });
  });

  it("never nets an edit of a created file below zero", () => {
    const changes = summarizeTurnChanges("turn", [
      write("w1", "/repo/a.ts", "x\n"),
      edit("e1", "/repo/a.ts", "p\nq\nx\n", "x\n"),
    ]);

    expect(changes?.files[0]).toMatchObject({ kind: "added", additions: 0, deletions: 0 });
  });

  it("keeps an edited file edited when it is written afterwards", () => {
    const changes = summarizeTurnChanges("turn", [
      edit("e1", "/a", "x\n", "y\n"),
      write("w1", "/a", "1\n2\n3\n"),
    ]);

    expect(changes?.files).toEqual([
      { filePath: "/a", anchorCallId: "e1", kind: "edited", additions: 3, deletions: 0 },
    ]);
    expect(changes).toMatchObject({ additions: 3, deletions: 0 });
  });

  it("lists the legacy Multiple files label as no file", () => {
    expect(summarizeTurnChanges("turn", [edit("e1", "Multiple files", "a", "b")])).toBeNull();
  });

  it("merges relative and absolute spellings of one file", () => {
    const changes = summarizeTurnChanges(
      "turn",
      [
        write("w1", "/repo/src/a.ts", "1\n2\n"),
        edit("e1", "./src//a.ts", "2\n", "2\n3\n"),
        edit("e2", "src/b.ts", "a", "b"),
      ],
      "/repo/",
    );

    expect(changes?.files.map((file) => file.filePath)).toEqual([
      "/repo/src/a.ts",
      "/repo/src/b.ts",
    ]);
    expect(changes?.files[0]).toMatchObject({ kind: "added", additions: 3 });
  });

  it("does not count the truncation marker line of a written preview", () => {
    const marker = "\n[Output truncated; full output remains in the native transcript.]";
    const changes = summarizeTurnChanges("turn", [write("w1", "/a", `1\n2${marker}`)]);

    expect(changes?.additions).toBe(2);
  });

  it("skips failed and canceled calls, process paths and other tools", () => {
    const changes = summarizeTurnChanges("turn", [
      write("w1", "failed.ts", "x", "failed"),
      write("w2", "canceled.ts", "x", "canceled"),
      write("w3", "proc://1234/stdin", "x"),
      call("r1", { type: "read", filePath: "read.ts" }),
      call("s1", { type: "shell", command: "git status" }),
    ]);

    expect(changes).toBeNull();
  });

  it("counts a running call so the card updates while the turn works", () => {
    const changes = summarizeTurnChanges("turn", [write("w1", "live.ts", "x\n", "running")]);

    expect(changes?.files).toEqual([
      { filePath: "live.ts", anchorCallId: "w1", kind: "added", additions: 1, deletions: 0 },
    ]);
  });
});

describe("createTurnChangesIndexer", () => {
  it("indexes each response by its assistant messages", () => {
    const index = createTurnChangesIndexer()({
      tail: [
        user("u1"),
        write("w1", "a.ts", "a"),
        assistant("a1"),
        user("u2"),
        assistant("a2"),
        user("u3"),
        edit("e1", "b.ts", "b", "c"),
        assistant("a3"),
      ],
      head: [],
    });

    expect(index.get("a1")?.files.map((file) => file.filePath)).toEqual(["a.ts"]);
    expect(index.get("a1")?.key).toBe("u1");
    expect(index.get("a2")).toBeNull();
    expect(index.get("a3")?.files.map((file) => file.filePath)).toEqual(["b.ts"]);
    expect(index.latest).toBe(index.get("a3"));
  });

  it("continues the tail's last response with the streaming head", () => {
    const indexTurnChanges = createTurnChangesIndexer();
    const tail = [user("u1"), write("w1", "a.ts", "a")];
    const first = indexTurnChanges({ tail, head: [assistant("a1")] });
    const second = indexTurnChanges({ tail, head: [assistant("a1"), write("w2", "b.ts", "b")] });

    expect(first.latest?.files.map((file) => file.filePath)).toEqual(["a.ts"]);
    expect(second.latest?.files.map((file) => file.filePath)).toEqual(["a.ts", "b.ts"]);
    expect(second.get("a1")).toBe(second.latest);
    // Rescanning a shorter head must not see calls an earlier head appended.
    const third = indexTurnChanges({ tail, head: [assistant("a1")] });
    expect(third.latest?.files.map((file) => file.filePath)).toEqual(["a.ts"]);
  });

  it("keeps a response's changes object while its calls are unchanged", () => {
    const indexTurnChanges = createTurnChangesIndexer();
    const finished = [user("u1"), write("w1", "a.ts", "a"), assistant("a1")];
    const first = indexTurnChanges({ tail: finished, head: [] });
    const second = indexTurnChanges({ tail: [...finished, user("u2")], head: [] });
    const third = indexTurnChanges({ tail: [...finished, user("u2")], head: [assistant("a2")] });

    expect(second.get("a1")).toBe(first.get("a1"));
    expect(third.get("a1")).toBe(first.get("a1"));
    expect(third.latest).toBeNull();
  });

  it("rebuilds the summaries when the cwd changes and keeps them when it does not", () => {
    const indexTurnChanges = createTurnChangesIndexer();
    const tail = [
      user("u1"),
      write("w1", "/repo/a.ts", "a"),
      edit("e1", "a.ts", "a", "b"),
      assistant("a1"),
    ];
    const bare = indexTurnChanges({ tail, head: [] });
    const rooted = indexTurnChanges({ tail, head: [], cwd: "/repo" });
    const again = indexTurnChanges({ tail, head: [], cwd: "/repo" });

    expect(bare.get("a1")?.files).toHaveLength(2);
    expect(rooted.get("a1")?.files).toHaveLength(1);
    expect(rooted.get("a1")).not.toBe(bare.get("a1"));
    expect(again.get("a1")).toBe(rooted.get("a1"));
  });
});
