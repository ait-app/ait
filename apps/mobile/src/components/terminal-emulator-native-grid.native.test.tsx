/** @vitest-environment jsdom */
import React, { createRef, useImperativeHandle } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  GestureResponderEvent,
  LayoutChangeEvent,
  PanResponderCallbacks,
  PanResponderGestureState,
} from "react-native";
import type { TerminalState } from "@ait/protocol/messages";
import type { TerminalEmulatorHandle, TerminalEmulatorProps } from "./terminal-emulator-contract";
import type { TerminalViewportState } from "../terminal/native-renderer/headless-terminal-state";
import type { TerminalGridCellMetrics } from "../terminal/native-renderer/terminal-grid-metrics";
import type { TerminalSelectionRange } from "../terminal/native-renderer/terminal-selection";
import type { TerminalInputHandle } from "../terminal/native-renderer/terminal-input.native";
import type { NativeTerminalKey } from "../terminal/native-renderer/terminal-key-events";
import NativeGridTerminalEmulator from "./terminal-emulator-native-grid.native";

interface GridProps {
  state: TerminalViewportState;
  selection: TerminalSelectionRange | null;
  fontFamily?: string;
  fontSize?: number;
  onCellMetricsChange: (metrics: TerminalGridCellMetrics) => void;
}

interface InputProps {
  ref: React.Ref<TerminalInputHandle>;
  isKeyboardVisible: boolean;
  onFocus: () => void;
  onInput: (data: string) => void;
  onTerminalKey: (key: NativeTerminalKey) => void;
}

const harness = vi.hoisted(() => ({
  pan: null as PanResponderCallbacks | null,
  onLayout: null as ((event: LayoutChangeEvent) => void) | null,
  grid: null as GridProps | null,
  inputProps: null as InputProps | null,
  input: { focus: vi.fn(), showKeyboard: vi.fn(), blur: vi.fn() },
  dismissKeyboard: vi.fn(),
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
// jsdom has no layout engine or touch responder: the test reports the surface size and drives the
// pan responder callbacks the component registers.
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Keyboard: { ...actual.Keyboard, dismiss: harness.dismissKeyboard },
    PanResponder: {
      create: (config: PanResponderCallbacks) => {
        harness.pan = config;
        return { panHandlers: {} };
      },
    },
    View: ({ onLayout, ...props }: React.ComponentProps<typeof actual.View>) => {
      if (onLayout) harness.onLayout = onLayout;
      return <actual.View {...props} />;
    },
  };
});
vi.mock("../terminal/native-renderer/terminal-grid-view.native", () => ({
  TerminalGridView: (props: GridProps) => {
    harness.grid = props;
    return (
      <div data-testid="grid">
        {props.state.grid.map((row, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- rows have no identity
          <div key={index}>{row.map((cell) => cell.char).join("")}</div>
        ))}
      </div>
    );
  },
}));
vi.mock("../terminal/native-renderer/terminal-input.native", () => ({
  TerminalInput: (props: InputProps) => {
    harness.inputProps = props;
    useImperativeHandle(props.ref, () => harness.input, []);
    return <div data-testid="terminal-input" />;
  },
}));

const CELL: TerminalGridCellMetrics = { cellWidth: 10, cellHeight: 20 };

function gesture(input: Partial<PanResponderGestureState> = {}): PanResponderGestureState {
  return {
    stateID: 1,
    moveX: 0,
    moveY: 0,
    x0: 0,
    y0: 0,
    dx: 0,
    dy: 0,
    vx: 0,
    vy: 0,
    numberActiveTouches: 1,
    _accountsForMovesUpTo: 0,
    ...input,
  };
}

function touch(x: number, y: number): GestureResponderEvent {
  return { nativeEvent: { locationX: x, locationY: y } } as GestureResponderEvent;
}

function gridText(): string[] {
  return (harness.grid?.state.grid ?? []).map((row) =>
    row
      .map((cell) => cell.char)
      .join("")
      .trimEnd(),
  );
}

function snapshot(lines: string[], cols = 10): TerminalState {
  return {
    rows: lines.length,
    cols,
    grid: lines.map((line) =>
      Array.from({ length: cols }, (_, col) => ({ char: line[col] ?? " " })),
    ),
    scrollback: [],
    cursor: { row: 0, col: 0 },
  } as TerminalState;
}

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
}

type Callbacks = Required<
  Pick<
    TerminalEmulatorProps,
    | "onInput"
    | "onFocus"
    | "onResize"
    | "onTerminalKey"
    | "onInputModeChange"
    | "onSelectionChange"
    | "onRendererReadyChange"
  >
>;

function createCallbacks(): { [K in keyof Callbacks]: ReturnType<typeof vi.fn<Callbacks[K]>> } {
  return {
    onInput: vi.fn<Callbacks["onInput"]>(),
    onFocus: vi.fn<Callbacks["onFocus"]>(),
    onResize: vi.fn<Callbacks["onResize"]>(),
    onTerminalKey: vi.fn<Callbacks["onTerminalKey"]>(),
    onInputModeChange: vi.fn<Callbacks["onInputModeChange"]>(),
    onSelectionChange: vi.fn<Callbacks["onSelectionChange"]>(),
    onRendererReadyChange: vi.fn<Callbacks["onRendererReadyChange"]>(),
  };
}

async function mount(props: Partial<TerminalEmulatorProps> = {}) {
  const ref = createRef<TerminalEmulatorHandle>();
  const callbacks = createCallbacks();
  const element = (extra: Partial<TerminalEmulatorProps> = {}) => (
    <NativeGridTerminalEmulator
      ref={ref}
      streamKey="stream-1"
      supportsTerminalInputModeReplay
      scrollbackLines={200}
      {...callbacks}
      {...props}
      {...extra}
    />
  );
  const view = render(element());
  await settle();
  return {
    ref,
    callbacks,
    handle: () => ref.current!,
    rerender: async (extra: Partial<TerminalEmulatorProps>) => {
      view.rerender(element(extra));
      await settle();
    },
    unmount: () => view.unmount(),
  };
}

/** Reports a 40x10 cell surface: the layout first, then the measured cell size. */
async function measure(width = 400, height = 200) {
  await act(async () => {
    harness.onLayout?.({ nativeEvent: { layout: { width, height } } } as LayoutChangeEvent);
    harness.grid?.onCellMetricsChange(CELL);
  });
  await settle();
}

async function write(handle: TerminalEmulatorHandle, text: string) {
  await act(async () => {
    handle.writeOutput(new TextEncoder().encode(text));
  });
  await settle();
}

function numberedLines(count: number): string {
  return Array.from({ length: count }, (_, index) => `line ${index}`).join("\r\n");
}

beforeEach(() => {
  vi.useFakeTimers();
  harness.pan = null;
  harness.onLayout = null;
  harness.grid = null;
  harness.inputProps = null;
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("native grid terminal emulator", () => {
  it("reports renderer readiness for its stream and withdraws it on unmount", async () => {
    const terminal = await mount();
    expect(terminal.callbacks.onRendererReadyChange.mock.calls).toEqual([
      [{ streamKey: "stream-1", isReady: true }],
    ]);
    expect(screen.getByTestId("terminal-surface")).toBeTruthy();

    terminal.unmount();
    expect(terminal.callbacks.onRendererReadyChange.mock.calls.at(-1)).toEqual([
      { streamKey: "stream-1", isReady: false },
    ]);
  });

  it("remounts the terminal for a new stream key", async () => {
    const terminal = await mount();
    await measure();
    await write(terminal.handle(), "old stream");
    expect(gridText()[0]).toBe("old stream");

    await terminal.rerender({ streamKey: "stream-2" });
    expect(terminal.callbacks.onRendererReadyChange.mock.calls.slice(-2)).toEqual([
      [{ streamKey: "stream-1", isReady: false }],
      [{ streamKey: "stream-2", isReady: true }],
    ]);
    expect(gridText().join("")).toBe("");
  });

  it("paints the initial snapshot before any output arrives", async () => {
    await mount({ initialSnapshot: snapshot(["hello", "world"]), testId: "custom-surface" });
    expect(screen.getByTestId("custom-surface")).toBeTruthy();
    expect(gridText()).toEqual(["hello", "world"]);
    expect(harness.grid?.selection).toBeNull();
  });

  it("measures rows and columns from the layout and cell metrics without claiming", async () => {
    const terminal = await mount();
    expect(terminal.callbacks.onResize).not.toHaveBeenCalled();
    await measure();
    expect(terminal.callbacks.onResize.mock.calls).toEqual([
      [{ rows: 10, cols: 40, shouldClaim: false, forceClaim: undefined }],
    ]);
    expect(harness.grid?.state.grid).toHaveLength(10);

    // The same measurement again is not reported twice.
    await measure();
    expect(terminal.callbacks.onResize).toHaveBeenCalledTimes(1);

    await measure(200, 100);
    expect(terminal.callbacks.onResize.mock.calls.at(-1)).toEqual([
      { rows: 5, cols: 20, shouldClaim: false, forceClaim: undefined },
    ]);
    expect(harness.grid?.state.grid).toHaveLength(5);
  });

  it("re-measures when a resize is requested without repeating an unchanged size", async () => {
    const terminal = await mount();
    await measure();
    await terminal.rerender({ resizeRequestToken: 1 });
    await terminal.rerender({ resizeRequestToken: 1, keyboardInset: 120 });
    expect(terminal.callbacks.onResize).toHaveBeenCalledTimes(1);
  });

  it("writes streamed output to the grid, including bytes split inside a character", async () => {
    const terminal = await mount();
    await measure();
    const bytes = new TextEncoder().encode("héllo");
    await act(async () => {
      terminal.handle().writeOutput(bytes.slice(0, 2));
      terminal.handle().writeOutput(bytes.slice(2));
      terminal.handle().writeOutput(new Uint8Array());
    });
    await settle();
    expect(gridText()[0]).toBe("héllo");
  });

  it("reports input mode changes from output and resets them when cleared", async () => {
    const terminal = await mount();
    await measure();
    await write(terminal.handle(), "\u001b[?2004hprompt");
    expect(terminal.callbacks.onInputModeChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ bracketedPaste: true }),
    );

    await act(async () => terminal.handle().paste("a\nb"));
    expect(terminal.callbacks.onInput).toHaveBeenLastCalledWith("\u001b[200~a\nb\u001b[201~");

    await act(async () => terminal.handle().clear());
    await settle();
    expect(terminal.callbacks.onInputModeChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ bracketedPaste: false }),
    );
    expect(gridText().join("")).toBe("");
  });

  it("replaces the screen with a restore frame and re-derives its input modes", async () => {
    const terminal = await mount();
    await measure();
    await write(terminal.handle(), "stale output");
    await act(async () => {
      terminal.handle().restoreOutput(new TextEncoder().encode("restored\u001b[?2004h"));
    });
    await settle();
    expect(gridText()[0]).toBe("restored");
    expect(terminal.callbacks.onInputModeChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ bracketedPaste: true }),
    );
  });

  it("renders a snapshot over existing output and empties the screen for a null snapshot", async () => {
    const terminal = await mount();
    await measure();
    await write(terminal.handle(), "before");
    await act(async () => terminal.handle().renderSnapshot(snapshot(["from snapshot"], 40)));
    await settle();
    expect(gridText()[0]).toBe("from snapshot");

    await act(async () => terminal.handle().renderSnapshot(null));
    await settle();
    expect(gridText().join("")).toBe("");
    // The rebuilt terminal still accepts output.
    await write(terminal.handle(), "after");
    expect(gridText()[0]).toBe("after");
  });

  it("pastes plain text with a size claim and ignores an empty paste", async () => {
    const terminal = await mount();
    await measure();
    await act(async () => terminal.handle().paste(""));
    expect(terminal.callbacks.onInput).not.toHaveBeenCalled();

    await act(async () => terminal.handle().paste("ls -la"));
    expect(terminal.callbacks.onInput).toHaveBeenCalledWith("ls -la");
    expect(terminal.callbacks.onResize.mock.calls.at(-1)).toEqual([
      { rows: 10, cols: 40, shouldClaim: true, forceClaim: true },
    ]);
  });

  it("claims the measured size on request, and defers the claim until a size is known", async () => {
    const terminal = await mount();
    await act(async () => terminal.handle().claimSize());
    expect(terminal.callbacks.onResize).not.toHaveBeenCalled();

    await measure();
    expect(terminal.callbacks.onResize.mock.calls).toEqual([
      [{ rows: 10, cols: 40, shouldClaim: true, forceClaim: true }],
    ]);

    await act(async () => terminal.handle().claimSize());
    expect(terminal.callbacks.onResize.mock.calls.at(-1)).toEqual([
      { rows: 10, cols: 40, shouldClaim: true, forceClaim: true },
    ]);
    expect(terminal.callbacks.onResize).toHaveBeenCalledTimes(2);
  });

  it("forwards typed text and arrow keys without claiming the terminal size", async () => {
    const terminal = await mount({ isKeyboardVisible: true });
    await measure();
    expect(harness.inputProps?.isKeyboardVisible).toBe(true);
    terminal.callbacks.onResize.mockClear();

    await act(async () => {
      harness.inputProps?.onInput("x");
      harness.inputProps?.onTerminalKey("ArrowUp");
    });
    expect(terminal.callbacks.onInput).toHaveBeenCalledWith("x");
    expect(terminal.callbacks.onTerminalKey).toHaveBeenCalledWith({
      key: "ArrowUp",
      ctrl: false,
      shift: false,
      alt: false,
      meta: false,
    });
    expect(terminal.callbacks.onResize).not.toHaveBeenCalled();
  });

  it("reports focus and claims the size when the hidden input gains focus", async () => {
    const terminal = await mount();
    await measure();
    await act(async () => harness.inputProps?.onFocus());
    expect(terminal.callbacks.onFocus).toHaveBeenCalledTimes(1);
    expect(terminal.callbacks.onResize.mock.calls.at(-1)?.[0]).toMatchObject({ shouldClaim: true });
  });

  it("focuses the input when a focus request token arrives", async () => {
    const terminal = await mount();
    expect(harness.input.focus).not.toHaveBeenCalled();
    await terminal.rerender({ focusRequestToken: 1 });
    expect(harness.input.focus).toHaveBeenCalledTimes(1);
  });

  it("shows the keyboard with a size claim and dismisses it on blur", async () => {
    const terminal = await mount();
    await measure();
    await act(async () => terminal.handle().showKeyboard());
    expect(harness.input.showKeyboard).toHaveBeenCalledTimes(1);
    expect(terminal.callbacks.onResize.mock.calls.at(-1)?.[0]).toMatchObject({ shouldClaim: true });

    await act(async () => terminal.handle().blur());
    expect(harness.input.blur).toHaveBeenCalledTimes(1);
    expect(harness.dismissKeyboard).toHaveBeenCalledTimes(1);
  });

  describe("gestures", () => {
    async function press(x: number, y: number) {
      await act(async () => harness.pan?.onPanResponderGrant?.(touch(x, y), gesture()));
    }
    async function move(x: number, y: number, state: Partial<PanResponderGestureState>) {
      await act(async () => harness.pan?.onPanResponderMove?.(touch(x, y), gesture(state)));
    }
    async function release(x: number, y: number, state: Partial<PanResponderGestureState> = {}) {
      await act(async () => harness.pan?.onPanResponderRelease?.(touch(x, y), gesture(state)));
    }

    it("always claims a touch that starts on the terminal", async () => {
      await mount();
      expect(harness.pan?.onStartShouldSetPanResponder?.(touch(0, 0), gesture())).toBe(true);
      expect(harness.pan?.onStartShouldSetPanResponderCapture?.(touch(0, 0), gesture())).toBe(true);
    });

    it("claims vertical drags but leaves horizontal swipes to the parent", async () => {
      await mount();
      const vertical = gesture({ dx: 2, dy: 40 });
      const horizontal = gesture({ dx: 40, dy: 2 });
      expect(harness.pan?.onMoveShouldSetPanResponder?.(touch(0, 0), vertical)).toBe(true);
      expect(harness.pan?.onMoveShouldSetPanResponderCapture?.(touch(0, 0), vertical)).toBe(true);
      expect(harness.pan?.onMoveShouldSetPanResponder?.(touch(0, 0), horizontal)).toBe(false);
      expect(harness.pan?.onMoveShouldSetPanResponderCapture?.(touch(0, 0), horizontal)).toBe(
        false,
      );
    });

    it("focuses the input and claims the size on a tap", async () => {
      const terminal = await mount();
      await measure();
      await press(15, 10);
      await release(15, 10);
      expect(harness.input.focus).toHaveBeenCalledTimes(1);
      expect(terminal.callbacks.onResize.mock.calls.at(-1)?.[0]).toMatchObject({
        shouldClaim: true,
      });
      expect(harness.grid?.selection).toBeNull();
    });

    it("scrolls back through history on a drag and returns with the follow button", async () => {
      const terminal = await mount();
      await measure();
      await write(terminal.handle(), numberedLines(30));
      expect(gridText().at(-1)).toBe("line 29");
      expect(screen.queryByTestId("terminal-follow-bottom")).toBeNull();

      await press(50, 50);
      // Dragging down by three cell heights reveals three older rows.
      await move(50, 110, { dx: 0, dy: 60 });
      expect(gridText().at(-1)).toBe("line 26");
      const followButton = screen.getByTestId("terminal-follow-bottom");
      expect(followButton.textContent).toBe("workspace.terminal.bottom");

      // Moving back up by one cell scrolls one row toward the bottom.
      await move(50, 90, { dx: 0, dy: 40 });
      expect(gridText().at(-1)).toBe("line 27");
      await release(50, 90, { dx: 0, dy: 40 });
      // A scroll does not focus the input.
      expect(harness.input.focus).not.toHaveBeenCalled();

      await act(async () => followButton.click());
      expect(gridText().at(-1)).toBe("line 29");
      expect(screen.queryByTestId("terminal-follow-bottom")).toBeNull();
    });

    it("selects the pressed word after a long press and copies it", async () => {
      const terminal = await mount();
      await measure();
      await write(terminal.handle(), "hello world");

      await press(72, 10);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(harness.grid?.selection).toMatchObject({
        start: { row: 0, col: 6 },
        end: { row: 0, col: 10 },
      });
      expect(terminal.callbacks.onSelectionChange.mock.calls).toEqual([[true]]);
      await release(72, 10);
      // Releasing after the selection started keeps it and does not focus the input.
      expect(harness.grid?.selection).not.toBeNull();
      expect(harness.input.focus).not.toHaveBeenCalled();

      const clipboard = { writeText: vi.fn<(text: string) => Promise<void>>(async () => {}) };
      let copied = "";
      await act(async () => {
        copied = await terminal.handle().copySelection(clipboard);
      });
      expect(copied).toBe("world");
      expect(clipboard.writeText).toHaveBeenCalledWith("world");
      expect(harness.grid?.selection).toBeNull();
      expect(terminal.callbacks.onSelectionChange.mock.calls).toEqual([[true], [false]]);
    });

    it("extends an existing selection by dragging and clears it on a tap", async () => {
      const terminal = await mount();
      await measure();
      await write(terminal.handle(), "alpha beta gamma");
      await press(5, 10);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      await release(5, 10);
      expect(harness.grid?.selection).toMatchObject({
        start: { row: 0, col: 0 },
        end: { row: 0, col: 4 },
      });

      // A new touch with a selection present drags its end.
      await press(45, 10);
      await move(48, 10, { dx: 3, dy: 0 });
      expect(harness.grid?.selection?.end).toEqual({ row: 0, col: 4 });
      await move(95, 10, { dx: 50, dy: 0 });
      expect(harness.grid?.selection).toMatchObject({
        start: { row: 0, col: 0 },
        end: { row: 0, col: 9 },
      });
      await release(125, 10, { dx: 80, dy: 0 });
      expect(harness.grid?.selection?.end).toEqual({ row: 0, col: 12 });
      expect(harness.input.focus).not.toHaveBeenCalled();

      // Tapping while a selection exists clears it and focuses the input.
      await press(200, 100);
      await release(200, 100);
      expect(harness.grid?.selection).toBeNull();
      expect(harness.input.focus).toHaveBeenCalledTimes(1);
      expect(terminal.callbacks.onSelectionChange.mock.calls.at(-1)).toEqual([false]);
    });

    it("selects on release when the press outlasted the long-press delay", async () => {
      const terminal = await mount();
      await measure();
      await write(terminal.handle(), "hello world");
      await press(15, 10);
      // The responder is terminated and re-granted elsewhere; only the release timing remains.
      await act(async () => harness.pan?.onPanResponderTerminate?.(touch(15, 10), gesture()));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(harness.grid?.selection).toBeNull();

      await press(15, 10);
      vi.setSystemTime(Date.now() + 600);
      await release(15, 10);
      expect(harness.grid?.selection).toMatchObject({
        start: { row: 0, col: 0 },
        end: { row: 0, col: 4 },
      });
    });

    it("does not start a selection outside the measured grid", async () => {
      const terminal = await mount();
      await measure();
      await write(terminal.handle(), "hello");
      await press(-5, 10);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(harness.grid?.selection).toBeNull();
      expect(terminal.callbacks.onSelectionChange).not.toHaveBeenCalled();
    });

    it("ignores drags before the cell size has been measured", async () => {
      const terminal = await mount({ initialSnapshot: snapshot(["one", "two", "three"]) });
      await press(5, 5);
      await move(5, 65, { dx: 0, dy: 60 });
      await release(5, 65, { dx: 0, dy: 60 });
      expect(gridText()).toEqual(["one", "two", "three"]);
      expect(screen.queryByTestId("terminal-follow-bottom")).toBeNull();
      expect(terminal.callbacks.onSelectionChange).not.toHaveBeenCalled();
    });

    it("keeps waiting while a slow diagonal move is still ambiguous", async () => {
      await mount();
      await measure();
      await press(50, 50);
      await move(60, 55, { dx: 10, dy: 5 });
      expect(harness.grid?.selection).toBeNull();
      await release(60, 55, { dx: 10, dy: 5 });
      // Moving past the tap tolerance is neither a tap nor a selection.
      expect(harness.input.focus).not.toHaveBeenCalled();
    });
  });

  it("returns an empty copy when nothing is selected", async () => {
    const terminal = await mount();
    await measure();
    const clipboard = { writeText: vi.fn<(text: string) => Promise<void>>(async () => {}) };
    let copied = "x";
    await act(async () => {
      copied = await terminal.handle().copySelection(clipboard);
    });
    expect(copied).toBe("");
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });
});
