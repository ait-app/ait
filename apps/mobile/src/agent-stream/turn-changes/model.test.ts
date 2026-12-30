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

function patch(id: string, filePath: string, unifiedDiff: string) {
  return call(id, { type: "edit", filePath, unifiedDiff });
}

function shell(
  id: string,
  command: string,
  options: { exitCode?: number; cwd?: string; output?: string } = {},
) {
  return call(
    id,
    { type: "shell", command, ...options },
    options.exitCode ? "failed" : "completed",
  );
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

describe("summarizeTurnChanges, files the turn added and removed again", () => {
  it("leaves out a file the turn added and then removed", () => {
    const changes = summarizeTurnChanges(
      "turn",
      [
        write("w1", "/repo/scratch.py", "print(1)\n"),
        write("w2", "/repo/src/a.ts", "a\n"),
        write("w3", "tmp/b.txt", "b\n"),
        shell("s1", "python scratch.py; rm scratch.py tmp/b.txt"),
      ],
      "/repo",
    );

    expect(changes?.files.map((file) => file.filePath)).toEqual(["/repo/src/a.ts"]);
    expect(changes).toMatchObject({ additions: 1, deletions: 0 });
  });

  it("shows no card when every file was added and then removed", () => {
    const calls = [
      write("w1", "/tmp/work/a.py", "a\n"),
      write("w2", "/tmp/work/sub/b.py", "b\n"),
      shell("s1", "rm -rf /tmp/work"),
    ];

    expect(summarizeTurnChanges("turn", calls)).toBeNull();
  });

  it("resolves a removed path against the command's own directory", () => {
    const calls = [
      write("w1", "/repo/pkg/t.py", "t\n"),
      write("w2", "/repo/t.py", "t\n"),
      shell("s1", "rm t.py", { cwd: "/repo/pkg" }),
    ];

    expect(
      summarizeTurnChanges("turn", calls, "/repo")?.files.map((file) => file.filePath),
    ).toEqual(["/repo/t.py"]);
  });

  it("keeps an added file when the removal is not known to have happened", () => {
    const added = write("w1", "/repo/a.py", "a\n");
    for (const removal of [
      shell("s1", "rm /repo/a.py", { exitCode: 1 }),
      call("s2", { type: "shell", command: "rm /repo/a.py" }, "running"),
      shell("s3", "rm /repo/other.py"),
      shell("s4", "rm /repo"),
    ]) {
      expect(summarizeTurnChanges("turn", [added, removal])?.files).toHaveLength(1);
    }
  });

  it("keeps an added file when rm may have asked before removing it", () => {
    const added = write("w1", "/repo/a.py", "a\n");
    const marker = "\n[Output truncated; full output remains in the native transcript.]";
    const files = (removal: ToolCallItem) => summarizeTurnChanges("turn", [added, removal])?.files;

    // An `rm` aliased to `rm -i` asks, gets no answer, removes nothing and still succeeds.
    expect(files(shell("s1", "rm /repo/a.py", { output: "remove /repo/a.py? " }))).toHaveLength(1);
    expect(files(shell("s2", "rm /repo/a.py", { output: `log${marker}` }))).toHaveLength(1);
    expect(files(shell("s3", "rm /repo/a.py", { output: "ran a.py, ok" }))).toBeUndefined();
    expect(files(shell("s4", "rm -f /repo/a.py", { output: "remove a.py? " }))).toBeUndefined();
    expect(files(shell("s5", "/bin/rm /repo/a.py", { output: `log${marker}` }))).toBeUndefined();
  });

  it("does not resolve a relative path once the shell may have changed directory", () => {
    const calls = [
      write("w1", "/repo/notes.md", "root\n"),
      write("w2", "/repo/docs/notes.md", "docs\n"),
      shell("s1", "cd docs"),
      shell("s2", "rm notes.md"),
    ];
    const paths = (extra: ToolCallItem[]) =>
      summarizeTurnChanges("turn", [...calls, ...extra], "/repo")?.files.map((it) => it.filePath);

    expect(paths([])).toEqual(["/repo/notes.md", "/repo/docs/notes.md"]);
    expect(paths([shell("s3", "rm /repo/docs/notes.md")])).toEqual(["/repo/notes.md"]);
  });

  it("lists a removed file again when a later command names it", () => {
    const calls = [
      write("w1", "/repo/foo.py", "old\n"),
      write("w2", "/repo/foo_new.py", "new\n"),
      shell("s1", "rm /repo/foo.py"),
    ];
    const paths = (extra: ToolCallItem[]) =>
      summarizeTurnChanges("turn", [...calls, ...extra])?.files.map((file) => file.filePath);

    expect(paths([])).toEqual(["/repo/foo_new.py"]);
    expect(paths([shell("s2", "git status")])).toEqual(["/repo/foo_new.py"]);
    expect(paths([shell("s2", "mv foo_new.py foo.py", { exitCode: 1 })])).toEqual([
      "/repo/foo.py",
      "/repo/foo_new.py",
    ]);
  });

  it("lists a removed file again when a later command names its removed directory", () => {
    const calls = [
      write("w1", "/repo/out/sub/report.md", "r\n"),
      shell("s1", "rm -rf out", { cwd: "/repo" }),
    ];
    const paths = (extra: ToolCallItem[]) =>
      summarizeTurnChanges("turn", [...calls, ...extra])?.files.map((file) => file.filePath);

    expect(paths([shell("s2", "ls /repo")])).toBeUndefined();
    expect(paths([shell("s2", "mv out_tmp out")])).toEqual(["/repo/out/sub/report.md"]);
    expect(paths([shell("s2", "tar xf sub.tar")])).toEqual(["/repo/out/sub/report.md"]);
  });

  it("lists a removed file again, from its new first call, when the turn writes it again", () => {
    const changes = summarizeTurnChanges("turn", [
      write("w1", "/repo/a.py", "old\n"),
      shell("s1", "rm /repo/a.py"),
      write("w2", "/repo/a.py", "new\nlines\n"),
    ]);

    expect(changes?.files).toEqual([
      { filePath: "/repo/a.py", anchorCallId: "w2", kind: "added", additions: 2, deletions: 0 },
    ]);
  });

  it("keeps a file from before the turn that the turn removed", () => {
    const changes = summarizeTurnChanges("turn", [
      edit("e1", "/repo/a.ts", "one\n", "uno\n"),
      shell("s1", "rm /repo/a.ts"),
      patch("p1", "/repo/b.ts", "@@ -1,2 +0,0 @@\n-one\n-two\n"),
    ]);

    expect(changes?.files).toEqual([
      { filePath: "/repo/a.ts", anchorCallId: "e1", kind: "edited", additions: 1, deletions: 1 },
      { filePath: "/repo/b.ts", anchorCallId: "p1", kind: "edited", additions: 0, deletions: 2 },
    ]);
  });

  it("leaves out an added file that a patch deleted", () => {
    const changes = summarizeTurnChanges("turn", [
      write("w1", "/repo/a.md", "one\ntwo\n"),
      edit("e1", "/repo/a.md", "two\n", "two\nthree\n"),
      patch("p1", "/repo/a.md", "@@ -1,3 +0,0 @@\n-one\n-two\n-three\n"),
    ]);

    expect(changes).toBeNull();
  });

  it("keeps an added file whose shortened preview does not match the patch that deletes it", () => {
    const marker = "\n[Output truncated; full output remains in the native transcript.]";
    const changes = summarizeTurnChanges("turn", [
      write("w1", "/repo/a.md", `one\ntwo${marker}`),
      patch("p1", "/repo/a.md", "@@ -1,3 +0,0 @@\n-one\n-two\n-three\n"),
    ]);

    expect(changes?.files).toHaveLength(1);
  });

  it("keeps an added file when a patch does not remove all of its lines", () => {
    for (const unifiedDiff of [
      "@@ -1,2 +1,1 @@\n one\n-two\n",
      // Some adapters number every hunk from line 1, so the header alone proves nothing.
      "@@ -1,1 +0,0 @@\n-two\n",
      "@@ -2,2 +0,0 @@\n-two\n-three\n",
      "-2|two",
    ]) {
      const changes = summarizeTurnChanges("turn", [
        write("w1", "/repo/a.md", "one\ntwo\nthree\n"),
        patch("p1", "/repo/a.md", unifiedDiff),
      ]);

      expect(changes?.files[0]).toMatchObject({ kind: "added", anchorCallId: "w1" });
    }
  });

  it("keeps a file whose edit a later edit put back", () => {
    // Recorded edits do not prove the file is back to where it started.
    const changes = summarizeTurnChanges("turn", [
      patch("p1", "/repo/a.ts", "@@ -1,2 +1,3 @@\n one\n+log\n two\n"),
      patch("p2", "/repo/a.ts", "@@ -1,3 +1,2 @@\n one\n-log\n two\n"),
    ]);

    expect(changes?.files).toEqual([
      { filePath: "/repo/a.ts", anchorCallId: "p1", kind: "edited", additions: 1, deletions: 1 },
    ]);
  });
});

describe("createTurnChangesIndexer", () => {
  it("keeps a response's changes object while a shell call streams output", () => {
    const indexTurnChanges = createTurnChangesIndexer();
    const tail = [user("u1"), write("w1", "a.ts", "a")];
    const running = (output: string) =>
      call("s1", { type: "shell", command: "npm test", output }, "running");
    const first = indexTurnChanges({ tail, head: [running("1 passed")] });
    const second = indexTurnChanges({ tail, head: [running("1 passed\n2 passed")] });
    const finished = indexTurnChanges({ tail, head: [shell("s1", "rm a.ts")] });

    expect(first.latest?.files).toHaveLength(1);
    expect(second.latest).toBe(first.latest);
    expect(finished.latest).toBeNull();
  });

  it("drops a response's card once its only file is removed, and not for a later turn's removal", () => {
    const indexTurnChanges = createTurnChangesIndexer();
    const tail = [user("u1"), write("w1", "/tmp/a.py", "a"), assistant("a1")];
    const removal = shell("s1", "rm /tmp/a.py");

    expect(indexTurnChanges({ tail, head: [] }).latest?.files).toHaveLength(1);
    expect(indexTurnChanges({ tail, head: [removal, assistant("a2")] }).get("a1")).toBeNull();
    const later = indexTurnChanges({ tail, head: [user("u2"), removal, assistant("a2")] });
    expect(later.get("a1")?.files).toHaveLength(1);
    expect(later.get("a2")).toBeNull();
  });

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

describe("recorded checkout changes", () => {
  const file = { path: "generated.ts", added: true, deleted: false, additions: 3, deletions: 0 };
  const snapshot = (files: (typeof file)[]): StreamItem => ({
    kind: "plugin",
    id: "ait/s",
    pluginId: "ait",
    pluginItemId: "s",
    itemKind: "turn-changes",
    version: 1,
    timestamp,
    data: { files },
  });

  it("replaces live estimates and survives loading only the end of a long response", () => {
    const index = createTurnChangesIndexer();
    const tail = [user("user"), write("w1", "temp", "a"), assistant("answer")];
    const head = [snapshot([file])];
    expect(index({ tail, head: [], cwd: "/repo" }).get("answer")?.files[0].filePath).toBe(
      "/repo/temp",
    );
    const recorded = index({ tail, head, cwd: "/repo" }).get("answer");
    expect(recorded?.files).toEqual([
      {
        filePath: "/repo/generated.ts",
        kind: "added",
        additions: 3,
        deletions: 0,
        anchorCallId: "ait/s",
      },
    ]);
    const partial = index({ tail: [assistant("answer"), ...head], head: [], cwd: "/repo" });
    expect(partial.get("answer")?.files).toEqual(recorded?.files);
  });

  it("keeps the turn's checkpoint, and the files beside an unreadable one", () => {
    const tail = [assistant("answer")];
    const read = (checkpoint: unknown) =>
      createTurnChangesIndexer()({
        tail,
        head: [{ ...snapshot([file]), data: { files: [file], checkpoint } } as StreamItem],
      }).latest;
    const checkpoint = { backend: "worktree", commit: "c0ffee" };
    expect(read(checkpoint)?.checkpoint).toEqual(checkpoint);
    for (const unreadable of [undefined, { backend: "worktree" }, { ...checkpoint, commit: "" }]) {
      expect(read(unreadable)?.files).toHaveLength(1);
      expect(read(unreadable)).not.toHaveProperty("checkpoint");
    }
  });

  it("treats an empty snapshot as a net revert and preserves external writes", () => {
    const index = createTurnChangesIndexer();
    const tail = [write("w1", "temp", "a"), assistant("answer")];
    expect(index({ tail, head: [snapshot([])], cwd: "/repo" }).get("answer")).toBeNull();
    const external = write("w2", "/repo-other/path", "a");
    expect(
      index({ tail: [external, ...tail], head: [snapshot([])], cwd: "/repo" }).latest?.files,
    ).toEqual([expect.objectContaining({ filePath: "/repo-other/path" })]);
  });

  it("keeps a snapshot with its turn when a follow-up prompt is hidden", () => {
    const tail = [
      { ...assistant("first"), turnId: "one" },
      { ...snapshot([file]), turnId: "one" },
    ];
    const head = [
      { ...write("tool", "follow-up", "a"), turnId: "two" },
      { ...assistant("second"), turnId: "two" },
    ];
    const index = createTurnChangesIndexer();
    const live = index({ tail, head });
    expect(live.get("first")?.files[0].filePath).toBe("generated.ts");
    expect(live.get("second")?.files[0].filePath).toBe("follow-up");
    const done = index({
      tail,
      head: [...head, { ...snapshot([]), id: "ait/end", turnId: "two" }],
    });
    expect(done.get("first")?.files[0].filePath).toBe("generated.ts");
    expect(done.get("second")).toBeNull();
  });

  it("resolves parent segments and Windows separators before replacing tool estimates", () => {
    const index = createTurnChangesIndexer();
    const tail = [
      write("external", "../notes", "text"),
      write("internal", "c:\\Repo\\generated.ts", "old"),
      assistant("answer"),
    ];
    const result = index({ tail, head: [snapshot([file])], cwd: "C:/repo" });
    expect(result.latest?.files.map((change) => change.anchorCallId)).toEqual([
      "ait/s",
      "external",
    ]);
  });

  it("falls back for invalid or unrelated snapshots", () => {
    const tail = [{ ...assistant("answer"), turnId: "first" }];
    for (const item of [
      { ...snapshot([file]), turnId: "other" },
      snapshot([{ ...file, path: "../outside" }]),
      { ...snapshot([file]), version: 2 },
    ]) {
      expect(createTurnChangesIndexer()({ tail, head: [item], cwd: "/repo" }).latest).toBeNull();
    }
  });
});
