import { afterEach, describe, expect, it, vi } from "vitest";
import { hydrateStreamState, type StreamItem } from "@/types/stream";
import { ChatFindModel, type ChatFindOperations } from "./model";

function response(locations: Array<{ seq: number; role: "user" | "assistant"; count?: number }>) {
  return {
    agentId: "agent",
    requestId: "request",
    epoch: "epoch",
    locations,
    nextCursor: null,
    error: null,
  };
}
function message(seq: number, text = "target"): StreamItem {
  return {
    id: `row-${seq}`,
    kind: "assistant_message",
    text,
    timestamp: new Date(0),
    timelineCursor: { epoch: "epoch", seq },
  };
}

it("loads an older location and searches a response merged across suppressed tasks once", async () => {
  const source = [
    { type: "assistant_message" as const, text: "first **target** " },
    {
      type: "tool_call" as const,
      callId: "task",
      name: "TaskCreate",
      status: "completed" as const,
      detail: { type: "unknown" as const, input: {}, output: null },
      error: null,
    },
    { type: "assistant_message" as const, text: "second target" },
  ];
  const history = hydrateStreamState(
    source.map((item, index) => ({
      event: { type: "timeline" as const, provider: "claude" as const, item },
      timestamp: new Date(0),
      timelineCursor: { epoch: "epoch", seq: index + 1 },
    })),
    { source: "canonical" },
  );
  expect(history).toHaveLength(1);
  const loaded: number[] = [];
  const revealed: number[] = [];
  const model = new ChatFindModel({
    async search() {
      return response([
        { seq: 1, role: "assistant" },
        { seq: 3, role: "assistant" },
      ]);
    },
    async load(_epoch, seq) {
      loaded.push(seq);
      model.updateHistory("epoch", history);
    },
    async reveal(_id, _query, occurrence) {
      revealed.push(occurrence);
      return { count: 2, occurrence: occurrence < 0 ? 1 : occurrence };
    },
    clear() {},
  });
  try {
    model.updateHistory("epoch", []);
    model.open();
    model.setQuery("target");
    await expect.poll(() => model.getSnapshot().phase).toBe("ready");
    model.next();
    await expect.poll(() => model.getSnapshot().occurrence).toBe(1);
    model.next();
    await expect.poll(() => revealed).toEqual([0, 1, 0]);
    model.previous();
    await expect.poll(() => model.getSnapshot().occurrence).toBe(1);
    expect(loaded).toEqual([1]);
  } finally {
    model.close();
  }
});

it("skips a source-only candidate and highlights a displayed match", async () => {
  const revealed: string[] = [];
  const model = new ChatFindModel({
    async search() {
      return response([
        { seq: 1, role: "assistant" },
        { seq: 2, role: "assistant" },
      ]);
    },
    async load() {
      throw new Error("Already loaded");
    },
    async reveal(id) {
      revealed.push(id);
      return { count: id === "row-1" ? 0 : 1, occurrence: 0 };
    },
    clear() {},
  });
  try {
    model.updateHistory("epoch", [message(1), message(2)]);
    model.open();
    model.setQuery("target");
    await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-2");
    expect(revealed).toEqual(["row-1", "row-2"]);
    expect(model.getSnapshot().phase).toBe("ready");
  } finally {
    model.close();
  }
});

it("ignores replies after closing and does not navigate", async () => {
  let finish!: (value: ReturnType<typeof response>) => void;
  const calls: string[] = [];
  const model = new ChatFindModel({
    search() {
      calls.push("search");
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    async load() {
      calls.push("load");
    },
    async reveal() {
      calls.push("reveal");
      return { count: 1, occurrence: 0 };
    },
    clear() {},
  });
  model.updateHistory("epoch", [message(1)]);
  model.open();
  model.setQuery("target");
  await expect.poll(() => calls).toEqual(["search"]);
  model.close();
  finish(response([{ seq: 1, role: "assistant" }]));
  await Promise.resolve();
  expect(calls).toEqual(["search"]);
  expect(model.getSnapshot()).toMatchObject({ open: false, phase: "idle" });
});

it("retains a failed search for retry and distinguishes failure from zero matches", async () => {
  let disconnected = true;
  const operations: ChatFindOperations = {
    async search() {
      if (disconnected) throw new Error("Host disconnected");
      return response([]);
    },
    async load() {},
    async reveal() {
      return { count: 0, occurrence: 0 };
    },
    clear() {},
  };
  const model = new ChatFindModel(operations);
  try {
    model.updateHistory("epoch", []);
    model.open();
    model.setQuery("target");
    await expect.poll(() => model.getSnapshot().phase).toBe("error");
    expect(model.getSnapshot().failure).toBe("connection");
    disconnected = false;
    model.retry();
    await expect.poll(() => model.getSnapshot().phase).toBe("ready");
    expect(model.getSnapshot()).toMatchObject({ count: 0, failure: null });
  } finally {
    model.close();
  }
});

// `load` is a host RPC like `search`, so its failure is a connection failure and the
// widget must say so rather than blaming the reveal.
it("reports a failed timeline load as a connection failure", async () => {
  const model = new ChatFindModel({
    async search() {
      return response([{ seq: 1, role: "assistant" }]);
    },
    async load() {
      throw new Error("Host disconnected");
    },
    async reveal() {
      return { count: 1, occurrence: 0 };
    },
    clear() {},
  });
  try {
    model.updateHistory("epoch", []);
    model.open();
    model.setQuery("target");
    await expect.poll(() => model.getSnapshot().phase).toBe("error");
    expect(model.getSnapshot().failure).toBe("connection");
  } finally {
    model.close();
  }
});

it("reports a search result that outlived its epoch as a changed history", async () => {
  const model = new ChatFindModel({
    async search() {
      return response([{ seq: 1, role: "assistant" }]);
    },
    async load() {},
    async reveal() {
      return { count: 1, occurrence: 0 };
    },
    clear() {},
  });
  try {
    model.updateHistory("epoch", [message(1)]);
    model.open();
    model.setQuery("target");
    await expect.poll(() => model.getSnapshot().phase).toBe("ready");
    model.updateHistory("epoch-2", [message(1)]);
    expect(model.getSnapshot()).toMatchObject({ phase: "error", failure: "historyChanged" });
  } finally {
    model.close();
  }
});

it("can load a search location before the initial chat history has arrived", async () => {
  const model = new ChatFindModel({
    async search() {
      return response([{ seq: 1, role: "assistant" }]);
    },
    async load() {
      model.updateHistory("epoch", [message(1)]);
    },
    async reveal() {
      return { count: 1, occurrence: 0 };
    },
    clear() {},
  });
  try {
    model.updateHistory(null, []);
    model.open();
    model.setQuery("target");
    await expect.poll(() => model.getSnapshot().phase).toBe("ready");
    expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-1", count: 1, failure: null });
  } finally {
    model.close();
  }
});

// The scope of the search is the whole chat, so the position spans every located
// message: the host's estimate until a message is on screen, the rendered count after.
it("reports the position across the whole chat and corrects it with rendered counts", async () => {
  const model = new ChatFindModel({
    async search() {
      return response([
        { seq: 1, role: "assistant", count: 2 },
        { seq: 2, role: "assistant", count: 3 },
      ]);
    },
    async load() {},
    async reveal(id, _query, occurrence) {
      const count = id === "row-1" ? 2 : 1;
      return { count, occurrence: occurrence < 0 ? count - 1 : occurrence };
    },
    clear() {},
  });
  try {
    model.updateHistory("epoch", [message(1), message(2)]);
    model.open();
    model.setQuery("target");
    await expect.poll(() => model.getSnapshot().phase).toBe("ready");
    expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-1", occurrence: 0, count: 5 });
    model.next();
    await expect.poll(() => model.getSnapshot().occurrence).toBe(1);
    expect(model.getSnapshot().count).toBe(5);
    model.next();
    await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-2");
    expect(model.getSnapshot()).toMatchObject({ occurrence: 2, count: 3 });
    model.previous();
    await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-1");
    expect(model.getSnapshot()).toMatchObject({ occurrence: 1, count: 3 });
    model.previous();
    await expect.poll(() => model.getSnapshot().occurrence).toBe(0);
    model.previous();
    await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-2");
    expect(model.getSnapshot()).toMatchObject({ occurrence: 2, count: 3 });
    model.next();
    await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-1");
    expect(model.getSnapshot()).toMatchObject({ occurrence: 0, count: 3 });
  } finally {
    model.close();
  }
});

it("totals every search page before navigating and removes rejected estimates", async () => {
  const cursors: Array<number | undefined> = [];
  const model = new ChatFindModel({
    async search(_query, cursor) {
      cursors.push(cursor);
      return cursor === undefined
        ? { ...response([{ seq: 1, role: "assistant", count: 2 }]), nextCursor: 1 }
        : response([
            { seq: 2, role: "assistant", count: 4 },
            { seq: 3, role: "assistant", count: 1 },
          ]);
    },
    async load() {},
    async reveal(id, _query, occurrence) {
      const count = id === "row-2" ? 0 : id === "row-1" ? 2 : 1;
      return { count, occurrence: occurrence < 0 ? count - 1 : occurrence };
    },
    clear() {},
  });
  try {
    model.updateHistory("epoch", [message(1), message(2), message(3)]);
    model.open();
    model.setQuery("target");
    await expect.poll(() => model.getSnapshot().phase).toBe("ready");
    expect(cursors).toEqual([undefined, 1]);
    expect(model.getSnapshot()).toMatchObject({ occurrence: 0, count: 7 });
    model.next();
    await expect.poll(() => model.getSnapshot().occurrence).toBe(1);
    model.next();
    await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-3");
    expect(model.getSnapshot()).toMatchObject({ occurrence: 2, count: 3 });
  } finally {
    model.close();
  }
});

// COMPAT(timelineSearchCount): a host that reports no counts is worth one match per
// located message until a reveal replaces the estimate with the rendered count.
it("counts one match per message from a host that reports no counts", async () => {
  const model = new ChatFindModel({
    async search() {
      return response([
        { seq: 1, role: "assistant" },
        { seq: 2, role: "assistant" },
      ]);
    },
    async load() {},
    async reveal(id, _query, occurrence) {
      const count = id === "row-1" ? 2 : 1;
      return { count, occurrence: occurrence < 0 ? count - 1 : occurrence };
    },
    clear() {},
  });
  try {
    model.updateHistory("epoch", [message(1), message(2)]);
    model.open();
    model.setQuery("target");
    await expect.poll(() => model.getSnapshot().phase).toBe("ready");
    expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-1", occurrence: 0, count: 3 });
    model.next();
    await expect.poll(() => model.getSnapshot().occurrence).toBe(1);
    model.next();
    await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-2");
    expect(model.getSnapshot()).toMatchObject({ occurrence: 2, count: 3 });
  } finally {
    model.close();
  }
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function operations(overrides: Partial<ChatFindOperations>): ChatFindOperations {
  return {
    async search() {
      return response([{ seq: 1, role: "assistant" }]);
    },
    async load() {},
    async reveal() {
      return { count: 1, occurrence: 0 };
    },
    clear() {},
    ...overrides,
  };
}

describe("chat find edge cases", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stays idle for a blank query without searching", () => {
    const search = vi.fn();
    const model = new ChatFindModel(operations({ search }));
    model.open();
    model.setQuery("   ");
    expect(model.getSnapshot()).toMatchObject({ query: "   ", phase: "idle", count: 0 });
    expect(search).not.toHaveBeenCalled();
    model.close();
  });

  it("searches again for the kept query when reopened", async () => {
    const search = vi.fn(async () => response([{ seq: 1, role: "assistant" as const }]));
    const model = new ChatFindModel(operations({ search }));
    try {
      model.updateHistory("epoch", [message(1)]);
      model.open();
      model.setQuery("target");
      await expect.poll(() => model.getSnapshot().phase).toBe("ready");
      model.close();
      model.open();
      expect(model.getSnapshot()).toMatchObject({ open: true, phase: "searching" });
      await expect.poll(() => model.getSnapshot().phase).toBe("ready");
      expect(search).toHaveBeenCalledTimes(2);
      model.open();
      expect(search).toHaveBeenCalledTimes(2);
    } finally {
      model.close();
    }
  });

  it("reports a changed history when a later page comes from another search epoch", async () => {
    const model = new ChatFindModel(
      operations({
        async search(_query, cursor) {
          return cursor === undefined
            ? { ...response([{ seq: 1, role: "assistant" }]), nextCursor: 1 }
            : { ...response([{ seq: 2, role: "assistant" }]), epoch: "epoch-2" };
        },
      }),
    );
    try {
      model.open();
      model.setQuery("target");
      await expect.poll(() => model.getSnapshot().phase).toBe("error");
      expect(model.getSnapshot().failure).toBe("historyChanged");
    } finally {
      model.close();
    }
  });

  it("reports a located match that never loads as a reveal failure", async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => undefined);
    const model = new ChatFindModel(operations({ load }));
    try {
      // A row from an older epoch never stands in for the located message.
      model.updateHistory("epoch", [
        { ...message(1), id: "stale", timelineCursor: { epoch: "old", seq: 1 } },
      ]);
      model.open();
      model.setQuery("target");
      await vi.advanceTimersByTimeAsync(120); // virtual time
      expect(load).toHaveBeenCalledWith("epoch", 1);
      expect(model.getSnapshot().phase).toBe("loading");
      await vi.advanceTimersByTimeAsync(5000); // virtual time
      expect(model.getSnapshot()).toMatchObject({ phase: "error", failure: "reveal" });
    } finally {
      model.close();
    }
  });

  it("drops a pending location wait when the search closes", async () => {
    const model = new ChatFindModel(operations({}));
    model.updateHistory("epoch", []);
    model.open();
    model.setQuery("target");
    await expect.poll(() => model.getSnapshot().phase).toBe("loading");
    model.close();
    await Promise.resolve();
    expect(model.getSnapshot()).toMatchObject({ open: false, phase: "idle", failure: null });
  });

  it("ignores a load that finishes after the search closed", async () => {
    const loading = deferred<void>();
    const reveal = vi.fn(async () => ({ count: 1, occurrence: 0 }));
    const model = new ChatFindModel(operations({ load: () => loading.promise, reveal }));
    model.updateHistory("epoch", []);
    model.open();
    model.setQuery("target");
    await expect.poll(() => model.getSnapshot().phase).toBe("loading");
    model.close();
    model.updateHistory("epoch", [message(1)]);
    loading.resolve();
    await loading.promise;
    await Promise.resolve();
    expect(reveal).not.toHaveBeenCalled();
    expect(model.getSnapshot().phase).toBe("idle");
  });

  it("ignores a located message that arrives together with closing", async () => {
    const reveal = vi.fn(async () => ({ count: 1, occurrence: 0 }));
    const model = new ChatFindModel(operations({ reveal }));
    model.updateHistory("epoch", []);
    model.open();
    model.setQuery("target");
    await expect.poll(() => model.getSnapshot().phase).toBe("loading");
    model.updateHistory("epoch", [message(1)]);
    model.close();
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    await Promise.resolve();
    expect(reveal).not.toHaveBeenCalled();
    expect(model.getSnapshot()).toMatchObject({ phase: "idle", selectedItemId: null });
  });

  it("ignores a reveal that finishes after the search closed", async () => {
    const revealing = deferred<{ count: number; occurrence: number }>();
    const model = new ChatFindModel(operations({ reveal: () => revealing.promise }));
    model.updateHistory("epoch", [message(1)]);
    model.open();
    model.setQuery("target");
    await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-1");
    model.close();
    revealing.resolve({ count: 1, occurrence: 0 });
    await revealing.promise;
    await Promise.resolve();
    expect(model.getSnapshot()).toMatchObject({ phase: "idle", count: 0, selectedItemId: null });
  });

  it("does not move before results are ready", () => {
    const reveal = vi.fn();
    const model = new ChatFindModel(operations({ reveal }));
    model.next();
    model.previous();
    expect(reveal).not.toHaveBeenCalled();
    expect(model.getSnapshot().phase).toBe("idle");
  });

  it("skips a rejected candidate when moving backwards", async () => {
    const revealed: string[] = [];
    const model = new ChatFindModel(
      operations({
        async search() {
          return response([
            { seq: 1, role: "assistant" },
            { seq: 2, role: "assistant" },
            { seq: 3, role: "assistant" },
          ]);
        },
        async reveal(id) {
          revealed.push(id);
          return { count: id === "row-3" ? 0 : 1, occurrence: 0 };
        },
      }),
    );
    try {
      model.updateHistory("epoch", [message(1), message(2), message(3)]);
      model.open();
      model.setQuery("target");
      await expect.poll(() => model.getSnapshot().phase).toBe("ready");
      expect(model.getSnapshot()).toMatchObject({ selectedItemId: "row-1", count: 3 });
      model.previous();
      await expect.poll(() => model.getSnapshot().selectedItemId).toBe("row-2");
      expect(revealed).toEqual(["row-1", "row-3", "row-2"]);
      expect(model.getSnapshot()).toMatchObject({ phase: "ready", occurrence: 1, count: 2 });
    } finally {
      model.close();
    }
  });

  it("ignores an in-message reveal that finishes after closing", async () => {
    let calls = 0;
    const revealing = deferred<{ count: number; occurrence: number }>();
    const model = new ChatFindModel(
      operations({
        reveal() {
          calls += 1;
          return calls === 1 ? Promise.resolve({ count: 2, occurrence: 0 }) : revealing.promise;
        },
      }),
    );
    model.updateHistory("epoch", [message(1)]);
    model.open();
    model.setQuery("target");
    await expect.poll(() => model.getSnapshot().phase).toBe("ready");
    model.next();
    expect(model.getSnapshot().phase).toBe("loading");
    model.close();
    revealing.resolve({ count: 2, occurrence: 1 });
    await revealing.promise;
    await Promise.resolve();
    expect(model.getSnapshot()).toMatchObject({ phase: "idle", occurrence: 0 });
  });

  it("reports a failed in-message reveal", async () => {
    let calls = 0;
    const model = new ChatFindModel(
      operations({
        async reveal() {
          calls += 1;
          if (calls === 1) return { count: 2, occurrence: 0 };
          throw new Error("renderer gone");
        },
      }),
    );
    try {
      model.updateHistory("epoch", [message(1)]);
      model.open();
      model.setQuery("target");
      await expect.poll(() => model.getSnapshot().phase).toBe("ready");
      model.next();
      await expect.poll(() => model.getSnapshot().phase).toBe("error");
      expect(model.getSnapshot()).toMatchObject({ failure: "reveal", selectedItemId: null });
    } finally {
      model.close();
    }
  });
});
