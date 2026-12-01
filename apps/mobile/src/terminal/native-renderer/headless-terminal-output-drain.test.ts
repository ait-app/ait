import { afterEach, describe, expect, test, vi } from "vitest";

import {
  createNativeHeadlessTerminal,
  type TerminalCellRow,
  type TerminalViewportState,
} from "./headless-terminal-state";
import { createNativeTerminalBenchmarkPayload } from "./native-terminal-benchmark-payload";
import {
  createNativeTerminalOutputDrain,
  NATIVE_TERMINAL_PARSE_CHUNK_CHARS,
} from "./headless-terminal-output-drain";
import { createNativeTerminalScreenModel, type TerminalScreenState } from "./terminal-screen-model";
import { renderTerminalSnapshotToAnsi } from "../runtime/terminal-snapshot";

const ROWS = 12;
const COLS = 80;

function rowText(row: TerminalViewportState["grid"][number]): string {
  return row
    .map((cell) => cell.char)
    .join("")
    .trimEnd();
}

function expectedBenchmarkLine(index: number): string {
  const label = `line ${index.toString().padStart(6, "0")} `;
  const body = "abcdefghijklmnopqrstuvwxyz0123456789 ".repeat(4);
  return (label + body).slice(0, COLS - 1);
}

function createFrameRecorder() {
  const frames: Array<() => void> = [];
  return {
    frames,
    scheduleFrame: (callback: () => void) => {
      frames.push(callback);
      return frames.length;
    },
    cancelFrame: () => {},
  };
}

function lineCells(line: string, cols: number): TerminalCellRow {
  const cells: TerminalCellRow = [];
  for (let index = 0; index < cols; index += 1) {
    cells.push({ char: line[index] ?? " ", width: 1 });
  }
  return cells;
}

function terminalStateFromLines(input: {
  lines: string[];
  rows: number;
  cols: number;
  cursor: TerminalViewportState["cursor"];
}) {
  const grid: TerminalCellRow[] = [];
  for (let row = 0; row < input.rows; row += 1) {
    grid.push(lineCells(input.lines[row] ?? "", input.cols));
  }
  return {
    rows: input.rows,
    cols: input.cols,
    grid,
    scrollback: [],
    cursor: input.cursor,
  };
}

async function runScheduledWork(input: {
  callbacks: Array<() => void>;
  flush: Promise<void>;
}): Promise<void> {
  while (input.callbacks.length > 0) {
    input.callbacks.shift()?.();
    await Promise.resolve();
  }
  await input.flush;
}

async function benchmarkSnapshot(lineCount: number) {
  const terminal = createNativeHeadlessTerminal({ rows: ROWS, cols: COLS, scrollbackLines: 100 });
  await terminal.write(
    createNativeTerminalBenchmarkPayload({ startLine: 0, lineCount, cols: COLS }),
  );
  return terminal.getState();
}

function createScreenRestorer(
  terminal: ReturnType<typeof createNativeHeadlessTerminal>,
  model: ReturnType<typeof createNativeTerminalScreenModel>,
) {
  const frameRecorder = createFrameRecorder();
  let screen: TerminalScreenState | null = null;
  const drain = createNativeTerminalOutputDrain({
    write: (chunk) => terminal.write(chunk),
    reset: () => terminal.reset(),
    getViewportState: () => {
      screen = model.sync({ visibleRows: ROWS });
      return screen.viewport;
    },
    onPaint: () => {},
    scheduleFrame: frameRecorder.scheduleFrame,
    cancelFrame: frameRecorder.cancelFrame,
  });

  return {
    async restore(snapshot: Awaited<ReturnType<typeof benchmarkSnapshot>>) {
      drain.restoreSnapshot(snapshot);
      await drain.flush();
      frameRecorder.frames[0]?.();
      return screen;
    },
  };
}

describe("native terminal output drain", () => {
  test("drains large bursts without waiting one frame per 2KB parse slice", async () => {
    const writes: string[] = [];
    const parseSamples: Array<{ parsedChars: number; queuedChars: number }> = [];
    const frameRecorder = createFrameRecorder();
    const payload = "x".repeat(NATIVE_TERMINAL_PARSE_CHUNK_CHARS * 2);
    const drain = createNativeTerminalOutputDrain({
      write: async (chunk) => {
        writes.push(chunk);
      },
      reset: () => {},
      getViewportState: () => ({
        rows: 1,
        cols: 1,
        firstRow: 0,
        oldestRow: 0,
        newestRow: 0,
        grid: [[{ char: "x" }]],
        cursor: { row: 0, col: 1 },
      }),
      onPaint: () => {},
      onParse: (sample) => parseSamples.push(sample),
      scheduleFrame: frameRecorder.scheduleFrame,
      cancelFrame: frameRecorder.cancelFrame,
    });

    drain.enqueueText(payload);
    await drain.flush();

    expect(writes.map((write) => write.length)).toEqual([
      NATIVE_TERMINAL_PARSE_CHUNK_CHARS,
      NATIVE_TERMINAL_PARSE_CHUNK_CHARS,
    ]);
    expect(writes.join("")).toBe(payload);
    expect(
      parseSamples.map(({ parsedChars, queuedChars }) => ({ parsedChars, queuedChars })),
    ).toEqual([
      {
        parsedChars: NATIVE_TERMINAL_PARSE_CHUNK_CHARS,
        queuedChars: NATIVE_TERMINAL_PARSE_CHUNK_CHARS,
      },
      { parsedChars: NATIVE_TERMINAL_PARSE_CHUNK_CHARS, queuedChars: 0 },
    ]);
    expect(frameRecorder.frames).toHaveLength(1);
  });

  test("paints the final bottom viewport after a high-output byte burst", async () => {
    const terminal = createNativeHeadlessTerminal({
      rows: ROWS,
      cols: COLS,
      scrollbackLines: 1000,
    });
    const paintedStates: TerminalViewportState[] = [];
    const frameRecorder = createFrameRecorder();
    const drain = createNativeTerminalOutputDrain({
      write: (chunk) => terminal.write(chunk),
      reset: () => terminal.reset(),
      getViewportState: () => terminal.getViewportState(),
      onPaint: (state) => paintedStates.push(state),
      scheduleFrame: frameRecorder.scheduleFrame,
      cancelFrame: frameRecorder.cancelFrame,
    });

    drain.enqueueText(
      createNativeTerminalBenchmarkPayload({ startLine: 0, lineCount: 250, cols: COLS }),
    );
    await drain.flush();
    frameRecorder.frames[0]?.();

    expect(
      paintedStates.map((state) => ({
        cursor: state.cursor,
        bottomRows: state.grid.slice(-2).map(rowText),
      })),
    ).toEqual([
      {
        cursor: { row: ROWS - 1, col: 0 },
        bottomRows: [expectedBenchmarkLine(249), ""],
      },
    ]);
  });

  test("restores replace old terminal state and discard stale queued output", async () => {
    const terminal = createNativeHeadlessTerminal({ rows: 4, cols: 32, scrollbackLines: 100 });
    const scheduledWork: Array<() => void> = [];
    const frameRecorder = createFrameRecorder();
    const drain = createNativeTerminalOutputDrain({
      write: (chunk) => terminal.write(chunk),
      reset: () => terminal.reset(),
      getViewportState: () => terminal.getViewportState(),
      onPaint: () => {},
      scheduleWork: (callback) => scheduledWork.push(callback),
      scheduleFrame: frameRecorder.scheduleFrame,
      cancelFrame: frameRecorder.cancelFrame,
    });
    const restoredSnapshot = terminalStateFromLines({
      rows: 4,
      cols: 32,
      lines: ["restored-one", "restored-two"],
      cursor: { row: 1, col: "restored-two".length },
    });

    await terminal.write("old-one\r\nold-two\r\nold-three\r\n");
    drain.enqueueText("stale-queued\r\n");
    drain.restoreText(renderTerminalSnapshotToAnsi(restoredSnapshot));
    await runScheduledWork({ callbacks: scheduledWork, flush: drain.flush() });

    const state = terminal.getViewportState();
    expect(state.grid.map(rowText)).toEqual(["restored-one", "restored-two", "", ""]);
    expect(state.cursor).toEqual(restoredSnapshot.cursor);
  });

  test("snapshot restore preserves a scrolled viewport anchor while replacing terminal state", async () => {
    const terminal = createNativeHeadlessTerminal({ rows: ROWS, cols: COLS, scrollbackLines: 100 });
    await terminal.write(
      createNativeTerminalBenchmarkPayload({ startLine: 0, lineCount: 30, cols: COLS }),
    );
    const model = createNativeTerminalScreenModel({ terminal });
    const before = model.scrollUp({ rows: 5, visibleRows: ROWS });
    const beforeTopRow = rowText(before.viewport.grid[0] ?? []);

    const screen = await createScreenRestorer(terminal, model).restore(await benchmarkSnapshot(35));

    expect({
      paintedMode: screen?.scroll.mode,
      paintedTopRow: rowText(screen?.viewport.grid[0] ?? []),
      beforeTopRow,
      restoredBottomRows: terminal.getState().grid.slice(-2).map(rowText),
    }).toEqual({
      paintedMode: "scrolled",
      paintedTopRow: beforeTopRow,
      beforeTopRow,
      restoredBottomRows: [expectedBenchmarkLine(34), ""],
    });
  });

  test("snapshot restore keeps a following viewport at the new bottom", async () => {
    const terminal = createNativeHeadlessTerminal({ rows: ROWS, cols: COLS, scrollbackLines: 100 });
    await terminal.write(
      createNativeTerminalBenchmarkPayload({ startLine: 0, lineCount: 10, cols: COLS }),
    );
    const model = createNativeTerminalScreenModel({ terminal });
    model.sync({ visibleRows: ROWS });

    const screen = await createScreenRestorer(terminal, model).restore(await benchmarkSnapshot(20));
    const paintedRows = screen?.viewport.grid.map(rowText).filter((line) => line.length > 0) ?? [];

    expect({ paintedMode: screen?.scroll.mode, bottomRows: paintedRows.slice(-2) }).toEqual({
      paintedMode: "following",
      bottomRows: [expectedBenchmarkLine(18), expectedBenchmarkLine(19)],
    });
  });
});

describe("native terminal output drain lifecycle", () => {
  const VIEWPORT = {
    rows: 1,
    cols: 1,
    firstRow: 0,
    oldestRow: 0,
    newestRow: 0,
    grid: [[{ char: "x" }]],
    cursor: { row: 0, col: 1 },
  } as TerminalViewportState;

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function createDrain(overrides: Partial<Parameters<typeof createNativeTerminalOutputDrain>[0]>) {
    const writes: string[] = [];
    const paints: TerminalViewportState[] = [];
    const reset = vi.fn();
    const drain = createNativeTerminalOutputDrain({
      write: async (chunk) => {
        writes.push(chunk);
      },
      reset,
      getViewportState: () => VIEWPORT,
      onPaint: (state) => paints.push(state),
      ...overrides,
    });
    return { drain, writes, paints, reset };
  }

  test("paints on the next animation frame by default and cancels it on clear", async () => {
    const frames = new Map<number, () => void>();
    let nextFrame = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal("cancelAnimationFrame", (frame: number) => frames.delete(frame));
    const { drain, paints } = createDrain({});

    drain.enqueueText("a");
    await drain.flush();
    expect(frames.size).toBe(1);
    drain.clear();
    expect(frames.size).toBe(0);

    drain.enqueueText("b");
    await drain.flush();
    [...frames.values()][0]?.();
    expect(paints).toEqual([VIEWPORT]);
  });

  test("falls back to timers when animation frames are unavailable", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", undefined);
    vi.stubGlobal("cancelAnimationFrame", undefined);
    const { drain, paints } = createDrain({});

    drain.enqueueText("a");
    await drain.flush();
    drain.clear();
    await vi.advanceTimersByTimeAsync(16); // virtual time
    expect(paints).toEqual([]);

    drain.enqueueText("b");
    await drain.flush();
    await vi.advanceTimersByTimeAsync(16); // virtual time
    expect(paints).toEqual([VIEWPORT]);
  });

  test("skips painting when no viewport is available or the drain was disposed", async () => {
    const frames: Array<() => void> = [];
    const getViewportState = vi.fn(() => null);
    const { drain, paints } = createDrain({
      getViewportState,
      scheduleFrame: (callback) => frames.push(callback),
      cancelFrame: () => {},
    });

    drain.enqueueText("a");
    await drain.flush();
    frames.shift()?.();
    expect(getViewportState).toHaveBeenCalledOnce();

    drain.enqueueText("b");
    await drain.flush();
    const frame = frames.shift();
    drain.dispose();
    frame?.();
    expect(getViewportState).toHaveBeenCalledOnce();
    expect(paints).toEqual([]);
  });

  test("ignores input after dispose and releases pending flush waiters", async () => {
    const work: Array<() => void> = [];
    const { drain, writes } = createDrain({
      scheduleWork: (callback) => work.push(callback),
      scheduleFrame: () => 1,
      cancelFrame: () => {},
    });

    drain.enqueueText("pending");
    expect(drain.getQueuedChars()).toBe(7);
    const flushed = drain.flush();
    drain.dispose();
    await flushed;
    expect(drain.getQueuedChars()).toBe(0);

    drain.enqueueText("late");
    drain.restoreText("late");
    drain.restoreSnapshot(
      terminalStateFromLines({ lines: [], rows: 1, cols: 1, cursor: { row: 0, col: 0 } }),
    );
    work.forEach((callback) => callback());
    expect(writes).toEqual([]);
    expect(drain.getQueuedChars()).toBe(0);
  });

  test("resolves an idle flush immediately and ignores empty text", async () => {
    const work: Array<() => void> = [];
    const { drain } = createDrain({ scheduleWork: (callback) => work.push(callback) });

    drain.enqueueText("");
    await drain.flush();

    expect(work).toEqual([]);
  });

  test("yields after the chunk budget for one turn and continues in the next", async () => {
    const work: Array<() => void> = [];
    const { drain, writes } = createDrain({
      scheduleWork: (callback) => work.push(callback),
      scheduleFrame: () => 1,
      cancelFrame: () => {},
      chunkChars: 2,
      chunksPerTurn: 2,
    });

    drain.enqueueText("abcdef");
    const flushed = drain.flush();
    work.shift()?.();
    await vi.waitFor(() => expect(work).toHaveLength(1));
    expect(writes).toEqual(["ab", "cd"]);
    expect(drain.getQueuedChars()).toBe(2);

    work.shift()?.();
    await flushed;
    expect(writes).toEqual(["ab", "cd", "ef"]);
  });

  test("drops the rest of a burst when it is cleared during a write", async () => {
    let finishWrite!: () => void;
    const writes: string[] = [];
    const onParse = vi.fn();
    const { drain } = createDrain({
      write: (chunk) => {
        writes.push(chunk);
        return new Promise<void>((resolve) => {
          finishWrite = resolve;
        });
      },
      onParse,
      scheduleFrame: () => 1,
      cancelFrame: () => {},
      chunkChars: 2,
    });

    drain.enqueueText("abcd");
    const flushed = drain.flush();
    await vi.waitFor(() => expect(writes).toEqual(["ab"]));
    drain.clear();
    finishWrite();
    await flushed;

    expect(writes).toEqual(["ab"]);
    expect(onParse).not.toHaveBeenCalled();
    expect(drain.getQueuedChars()).toBe(0);
  });
});
