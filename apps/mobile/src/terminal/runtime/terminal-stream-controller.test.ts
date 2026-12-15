import type { SessionOutboundMessage } from "@ait/protocol/messages";
import { describe, expect, it } from "vitest";

import {
  TerminalStreamController,
  type TerminalStreamControllerClient,
  type TerminalStreamControllerStatus,
} from "./terminal-stream-controller";

interface TerminalSnapshot {
  rows: number;
  cols: number;
  grid: Array<Array<{ char: string }>>;
  scrollback: Array<Array<{ char: string }>>;
  cursor: { row: number; col: number };
}

function terminalCellText(cell: { char: string }): string {
  return cell.char;
}

function terminalRowText(row: Array<{ char: string }>): string {
  return row.map(terminalCellText).join("");
}

function terminalSnapshotText(state: TerminalSnapshot): string {
  return state.grid.map(terminalRowText).join("\n");
}

function terminalOutput(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

type TerminalStreamEvent =
  | { terminalId: string; type: "output"; data: Uint8Array }
  | { terminalId: string; type: "snapshot"; state: TerminalSnapshot }
  | { terminalId: string; type: "restore"; data: Uint8Array }
  | { terminalId: string; type: "resize"; rows: number; cols: number };

class FakeTerminalStreamClient implements TerminalStreamControllerClient {
  private readonly updates = new Set<(message: SessionOutboundMessage) => void>();
  emitUpdate(message: SessionOutboundMessage): void {
    for (const receive of this.updates) receive(message);
  }
  private readonly listeners = new Set<(event: TerminalStreamEvent) => void>();
  public subscribeCalls: Array<{ terminalId: string; options?: unknown }> = [];
  public unsubscribeCalls: string[] = [];
  public resizeCalls: Array<{
    terminalId: string;
    rows: number;
    cols: number;
    intent?: "claim" | "update";
  }> = [];
  public nextSubscribeResults: Array<{
    terminalId: string;
    error?: string | null;
    readyError?: string;
  }> = [];

  observeTerminal: TerminalStreamControllerClient["observeTerminal"] = (
    terminalId,
    receive,
    options,
  ) => {
    this.subscribeCalls.push({ terminalId, ...(options ? { options } : {}) });
    const result = this.nextSubscribeResults.shift();
    if (!result) throw new Error("Missing fake subscribe result");
    const subscriptionId = `terminal-${this.subscribeCalls.length}`;
    const listener = (event: TerminalStreamEvent) => {
      if (event.terminalId === terminalId) receive({ ...event, subscriptionId });
    };
    this.listeners.add(listener);
    const ready = result.error
      ? Promise.reject(new Error(result.error))
      : Promise.resolve({
          terminalId,
          subscriptionId,
          slot: this.subscribeCalls.length,
          error: result.readyError ?? null,
          requestId: subscriptionId,
        });
    let released = false;
    return {
      subscriptionId,
      ready,
      subscribe: (observer) => {
        this.updates.add(observer.update);
        return () => {
          this.updates.delete(observer.update);
        };
      },
      release: async () => {
        if (released) return;
        released = true;
        this.listeners.delete(listener);
        this.unsubscribeCalls.push(terminalId);
      },
    };
  };

  sendTerminalInput(
    terminalId: string,
    message: { type: "resize"; rows: number; cols: number; intent?: "claim" | "update" },
  ): void {
    this.resizeCalls.push({
      terminalId,
      rows: message.rows,
      cols: message.cols,
      ...(message.intent ? { intent: message.intent } : {}),
    });
  }

  emit(event: TerminalStreamEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}

function createHarness(input?: { client?: FakeTerminalStreamClient }) {
  const client = input?.client ?? new FakeTerminalStreamClient();
  const outputs: Array<{ terminalId: string; data: Uint8Array }> = [];
  const restores: Array<{
    terminalId: string;
    data: Uint8Array;
    size?: { rows: number; cols: number };
  }> = [];
  const snapshots: Array<{ terminalId: string; text: string }> = [];
  const statuses: TerminalStreamControllerStatus[] = [];
  const exits: string[] = [];
  const controller = new TerminalStreamController({
    client,
    onExit: (terminalId) => exits.push(terminalId),
    getPreferredSize: () => ({ rows: 24, cols: 80 }),
    onOutput: (output) => {
      outputs.push(output);
    },
    onRestore: (restore) => {
      restores.push(restore);
    },
    onSnapshot: ({ terminalId, state }) => {
      snapshots.push({
        terminalId,
        text: terminalSnapshotText(state),
      });
    },
    onStatusChange: (status) => {
      statuses.push(status);
    },
  });

  return { client, controller, outputs, restores, snapshots, statuses, exits };
}

async function flushAsyncWork(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("terminal-stream-controller", () => {
  it("subscribes, resizes, and forwards snapshot/output events", async () => {
    const harness = createHarness();
    harness.client.nextSubscribeResults.push({ terminalId: "term-1", error: null });

    harness.controller.setTerminal({ terminalId: "term-1" });
    await flushAsyncWork();

    harness.client.emit({
      terminalId: "term-1",
      type: "snapshot",
      state: {
        rows: 1,
        cols: 5,
        grid: [[{ char: "h" }, { char: "e" }, { char: "l" }, { char: "l" }, { char: "o" }]],
        scrollback: [],
        cursor: { row: 0, col: 5 },
      },
    });
    const outputData = terminalOutput(" world");
    harness.client.emit({
      terminalId: "term-1",
      type: "output",
      data: outputData,
    });

    expect(harness.client.subscribeCalls).toEqual([{ terminalId: "term-1" }]);
    expect(harness.client.resizeCalls).toEqual([
      { terminalId: "term-1", rows: 24, cols: 80, intent: "claim" },
    ]);
    expect(harness.snapshots).toEqual([{ terminalId: "term-1", text: "hello" }]);
    expect(harness.outputs[0]?.data).toBe(outputData);
    expect(harness.outputs).toEqual([{ terminalId: "term-1", data: terminalOutput(" world") }]);
    expect(harness.statuses.at(-1)).toEqual({
      terminalId: "term-1",
      isAttaching: false,
      error: null,
    });
  });

  it("surfaces subscribe failures without retrying", async () => {
    const harness = createHarness();
    harness.client.nextSubscribeResults.push({
      terminalId: "term-1",
      error: "network disconnected",
    });

    harness.controller.setTerminal({ terminalId: "term-1" });
    await flushAsyncWork();

    expect(harness.client.subscribeCalls).toEqual([{ terminalId: "term-1" }]);
    expect(harness.statuses.at(-1)).toEqual({
      terminalId: "term-1",
      isAttaching: false,
      error: "network disconnected",
    });
  });

  it("releases the subscription when the attach payload reports an error", async () => {
    const harness = createHarness();
    harness.client.nextSubscribeResults.push({
      terminalId: "term-1",
      readyError: "terminal not found",
    });

    harness.controller.setTerminal({ terminalId: "term-1" });
    await flushAsyncWork();

    expect(harness.client.unsubscribeCalls).toEqual(["term-1"]);
    expect(harness.statuses.at(-1)).toEqual({
      terminalId: "term-1",
      isAttaching: false,
      error: "terminal not found",
    });
  });

  it("treats terminal exit as final and does not reconnect", async () => {
    const harness = createHarness();
    harness.client.nextSubscribeResults.push({ terminalId: "term-1", error: null });

    harness.controller.setTerminal({ terminalId: "term-1" });
    await flushAsyncWork();
    harness.controller.handleTerminalExit({ terminalId: "term-1" });
    await flushAsyncWork();

    expect(harness.client.subscribeCalls).toEqual([{ terminalId: "term-1" }]);
    expect(harness.statuses.at(-1)).toEqual({
      terminalId: "term-1",
      isAttaching: false,
      error: "Terminal exited",
    });
  });

  it("requests configured restore options and forwards restore output", async () => {
    const client = new FakeTerminalStreamClient();
    const harness = createHarness({ client });
    client.nextSubscribeResults.push({ terminalId: "term-1", error: null });
    const controller = new TerminalStreamController({
      client,
      getPreferredSize: () => ({ rows: 24, cols: 80 }),
      getRestoreOptions: () => ({
        mode: "visible-snapshot",
        scrollbackLines: 200,
        size: { rows: 24, cols: 80 },
      }),
      onOutput: (output) => harness.outputs.push(output),
      onRestore: (restore) => harness.restores.push(restore),
      onSnapshot: ({ terminalId, state }) => {
        harness.snapshots.push({
          terminalId,
          text: terminalSnapshotText(state),
        });
      },
    });

    controller.setTerminal({ terminalId: "term-1" });
    await flushAsyncWork();
    const restoreData = terminalOutput("restored");
    client.emit({
      terminalId: "term-1",
      type: "restore",
      data: restoreData,
    });
    controller.dispose();

    expect(client.subscribeCalls).toEqual([
      {
        terminalId: "term-1",
        options: {
          restore: {
            mode: "visible-snapshot",
            scrollbackLines: 200,
            size: { rows: 24, cols: 80 },
          },
        },
      },
    ]);
    expect(client.resizeCalls).toEqual([
      { terminalId: "term-1", rows: 24, cols: 80, intent: "claim" },
    ]);
    expect(harness.restores[0]?.data).toBe(restoreData);
    expect(harness.restores).toEqual([{ terminalId: "term-1", data: terminalOutput("restored") }]);
    expect(harness.outputs).toEqual([]);
  });

  it("unsubscribes when switching terminals and on dispose", async () => {
    const harness = createHarness();
    harness.client.nextSubscribeResults.push({ terminalId: "term-1", error: null });
    harness.client.nextSubscribeResults.push({ terminalId: "term-2", error: null });

    harness.controller.setTerminal({ terminalId: "term-1" });
    await flushAsyncWork();
    harness.controller.setTerminal({ terminalId: "term-2" });
    await flushAsyncWork();
    harness.controller.dispose();

    expect(harness.client.unsubscribeCalls).toEqual(["term-1", "term-2"]);
    expect(harness.statuses.at(-1)).toEqual({
      terminalId: null,
      isAttaching: false,
      error: null,
    });
  });
});

it("reports observation failure without declaring the PTY exited, then allows reattach", async () => {
  const h = createHarness();
  h.client.nextSubscribeResults.push({ terminalId: "term-1", error: null });
  h.controller.setTerminal({ terminalId: "term-1" });
  await flushAsyncWork();
  h.client.emitUpdate({
    type: "terminal.stream.exit",
    payload: {
      terminalId: "term-1",
      subscriptionId: "terminal-1",
      error: "Snapshot read failed",
    },
  });
  expect(h.statuses.at(-1)).toEqual({
    terminalId: "term-1",
    isAttaching: false,
    error: "Snapshot read failed",
  });
  expect(h.exits).toEqual([]);
  expect(h.client.unsubscribeCalls).toEqual(["term-1"]);
  h.client.nextSubscribeResults.push({ terminalId: "term-1", error: null });
  h.controller.setTerminal({ terminalId: "term-1" });
  await flushAsyncWork();
  h.client.emit({ terminalId: "term-1", type: "output", data: terminalOutput("STILL ALIVE") });
  expect(h.outputs).toHaveLength(1);
  expect(h.statuses.at(-1)?.error).toBe(null);
  h.controller.dispose();
});

describe("terminal size announced by the daemon", () => {
  async function attach(h: ReturnType<typeof createHarness>, terminalId: string) {
    h.client.nextSubscribeResults.push({ terminalId, error: null });
    h.controller.setTerminal({ terminalId });
    await flushAsyncWork();
  }

  it("restores the screen at the size the terminal changed to, without answering it", async () => {
    const h = createHarness();
    await attach(h, "term-1");
    const data = terminalOutput("screen at 30x100");

    h.client.emit({ terminalId: "term-1", type: "resize", rows: 30, cols: 100 });
    expect(h.restores).toEqual([]);
    expect(h.outputs).toEqual([]);
    h.client.emit({ terminalId: "term-1", type: "restore", data });

    expect(h.restores).toEqual([{ terminalId: "term-1", data, size: { rows: 30, cols: 100 } }]);
    // Only the claim made while attaching: an announced size is never sent back.
    expect(h.client.resizeCalls).toEqual([
      { terminalId: "term-1", rows: 24, cols: 80, intent: "claim" },
    ]);
    h.controller.dispose();
  });

  it("keeps the announced size for later restores until the terminal changes size again", async () => {
    const h = createHarness();
    await attach(h, "term-1");
    const data = terminalOutput("screen");

    h.client.emit({ terminalId: "term-1", type: "restore", data });
    h.client.emit({ terminalId: "term-1", type: "resize", rows: 30, cols: 100 });
    h.client.emit({ terminalId: "term-1", type: "restore", data });
    h.client.emit({ terminalId: "term-1", type: "output", data });
    h.client.emit({ terminalId: "term-1", type: "restore", data });
    h.client.emit({ terminalId: "term-1", type: "resize", rows: 10, cols: 40 });
    h.client.emit({ terminalId: "term-1", type: "restore", data });

    expect(h.restores.map((restore) => restore.size)).toEqual([
      undefined,
      { rows: 30, cols: 100 },
      { rows: 30, cols: 100 },
      { rows: 10, cols: 40 },
    ]);
    expect(h.outputs).toEqual([{ terminalId: "term-1", data }]);
    h.controller.dispose();
  });

  it("does not carry a size over to another terminal or to a new subscription", async () => {
    const h = createHarness();
    const data = terminalOutput("screen");
    await attach(h, "term-1");
    h.client.emit({ terminalId: "term-1", type: "resize", rows: 30, cols: 100 });
    h.client.emit({ terminalId: "term-2", type: "resize", rows: 5, cols: 5 });

    await attach(h, "term-2");
    h.client.emit({ terminalId: "term-2", type: "restore", data });
    await attach(h, "term-1");
    h.client.emit({ terminalId: "term-1", type: "restore", data });

    expect(h.restores).toEqual([
      { terminalId: "term-2", data },
      { terminalId: "term-1", data },
    ]);
    expect(h.restores.some((restore) => "size" in restore)).toBe(false);
    h.controller.dispose();
  });
});
