/** @vitest-environment jsdom */
import React, { createRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalState } from "@ait/protocol/messages";
import type { TerminalEmulatorHandle, TerminalEmulatorProps } from "./terminal-emulator-contract";
import TerminalEmulator from "./terminal-emulator";

interface FakeRuntime {
  callbacks: Record<string, unknown>;
  pendingModifiers: unknown;
  mounted: {
    root: HTMLElement;
    host: HTMLElement;
    initialSnapshot: TerminalState | null;
    scrollback: number;
    theme: { background?: string };
    fontFamily?: string;
    fontSize?: number;
  } | null;
  unmounted: boolean;
  bracketedPaste: boolean;
  calls: [method: string, argument?: unknown][];
}

const h = vi.hoisted(() => ({
  runtimes: [] as FakeRuntime[],
  openExternalUrl: vi.fn(),
  desktopHost: null as { platform?: string; webUtils?: unknown } | null,
}));

// The real runtime drives xterm against a browser canvas (see the *.browser.test.ts suites);
// here it is a recorder so the component's wiring can be observed.
vi.mock("../terminal/runtime/terminal-emulator-runtime", () => ({
  TerminalEmulatorRuntime: class implements FakeRuntime {
    callbacks: FakeRuntime["callbacks"] = {};
    pendingModifiers: unknown = null;
    mounted: FakeRuntime["mounted"] = null;
    unmounted = false;
    bracketedPaste = false;
    calls: FakeRuntime["calls"] = [];
    find = {
      setWidgetSize: (size: unknown) => this.calls.push(["find.setWidgetSize", size]),
      search: (query: string, direction: string) =>
        this.calls.push(["find.search", { query, direction }]),
      clear: () => this.calls.push(["find.clear"]),
    };
    constructor() {
      h.runtimes.push(this);
    }
    setCallbacks(input: { callbacks: FakeRuntime["callbacks"] }) {
      this.callbacks = input.callbacks;
    }
    setPendingModifiers(input: { pendingModifiers: unknown }) {
      this.pendingModifiers = input.pendingModifiers;
    }
    mount(input: NonNullable<FakeRuntime["mounted"]>) {
      this.mounted = input;
    }
    unmount() {
      this.unmounted = true;
    }
    getInputModeState() {
      return { bracketedPaste: this.bracketedPaste };
    }
    write(input: unknown) {
      this.calls.push(["write", input]);
    }
    restoreOutput(input: unknown) {
      this.calls.push(["restoreOutput", input]);
    }
    renderSnapshot(input: unknown) {
      this.calls.push(["renderSnapshot", input]);
    }
    clear() {
      this.calls.push(["clear"]);
    }
    resize(input: unknown) {
      this.calls.push(["resize", input]);
    }
    setTheme(input: unknown) {
      this.calls.push(["setTheme", input]);
    }
    setScrollback(input: unknown) {
      this.calls.push(["setScrollback", input]);
    }
    setFont(input: unknown) {
      this.calls.push(["setFont", input]);
    }
    focus() {
      this.calls.push(["focus"]);
      if (this.mounted) {
        this.mounted.host.tabIndex = -1;
        this.mounted.host.focus();
      }
    }
    blur() {
      this.calls.push(["blur"]);
    }
  },
}));
vi.mock("../utils/open-external-url", () => ({ openExternalUrl: h.openExternalUrl }));
vi.mock("@/desktop/host", () => ({ getDesktopHost: () => h.desktopHost }));

type Extra = Partial<TerminalEmulatorProps>;

function mount(props: Extra = {}) {
  const ref = createRef<TerminalEmulatorHandle>();
  const element = (extra: Extra) => (
    <TerminalEmulator
      ref={ref}
      streamKey="stream-1"
      supportsTerminalInputModeReplay
      scrollbackLines={1000}
      {...props}
      {...extra}
    />
  );
  const view = render(element({}));
  return {
    handle: () => ref.current!,
    root: () => screen.getByTestId(props.testId ?? "terminal-surface"),
    runtime: () => h.runtimes.at(-1)!,
    rerender: (extra: Extra) => view.rerender(element(extra)),
    unmount: () => view.unmount(),
  };
}

function callsTo(runtime: FakeRuntime, method: string): unknown[] {
  return runtime.calls.filter(([name]) => name === method).map(([, argument]) => argument);
}

function fileDrag(files: object[] = []) {
  return { dataTransfer: { types: ["Files"], files, dropEffect: "none" } };
}

beforeEach(() => {
  h.runtimes.length = 0;
  h.desktopHost = null;
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(window, "paseoDesktop");
});

describe("web terminal emulator", () => {
  it("mounts the runtime with its initial options and reports readiness for the stream", () => {
    const onRendererReadyChange = vi.fn();
    const onInput = vi.fn();
    const initialSnapshot = { rows: 2, cols: 2 } as TerminalState;
    const terminal = mount({
      testId: "my-terminal",
      initialSnapshot,
      fontFamily: "Fira Code",
      fontSize: 13,
      xtermTheme: { background: "#101010" },
      pendingModifiers: { ctrl: true, shift: false, alt: false },
      onRendererReadyChange,
      onInput,
    });

    const runtime = terminal.runtime();
    expect(h.runtimes).toHaveLength(1);
    expect(runtime.mounted).toMatchObject({
      root: terminal.root(),
      initialSnapshot,
      scrollback: 1000,
      theme: { background: "#101010" },
      fontFamily: "Fira Code",
      fontSize: 13,
    });
    expect(terminal.root().contains(runtime.mounted!.host)).toBe(true);
    expect(terminal.root().style.backgroundColor).toBe("rgb(16, 16, 16)");
    expect(runtime.pendingModifiers).toEqual({ ctrl: true, shift: false, alt: false });
    expect(runtime.callbacks.onInput).toBe(onInput);
    expect(runtime.callbacks.onOpenExternalUrl).toBe(h.openExternalUrl);
    expect(onRendererReadyChange.mock.calls).toEqual([[{ streamKey: "stream-1", isReady: true }]]);

    terminal.unmount();
    expect(runtime.unmounted).toBe(true);
    expect(onRendererReadyChange.mock.calls.at(-1)).toEqual([
      { streamKey: "stream-1", isReady: false },
    ]);
  });

  it("replaces the runtime when the stream changes", () => {
    const onRendererReadyChange = vi.fn();
    const terminal = mount({ onRendererReadyChange });
    const first = terminal.runtime();
    terminal.rerender({ streamKey: "stream-2" });
    expect(first.unmounted).toBe(true);
    expect(h.runtimes).toHaveLength(2);
    expect(terminal.runtime().unmounted).toBe(false);
    expect(onRendererReadyChange.mock.calls).toEqual([
      [{ streamKey: "stream-1", isReady: true }],
      [{ streamKey: "stream-1", isReady: false }],
      [{ streamKey: "stream-2", isReady: true }],
    ]);
  });

  it("keeps the runtime and pushes changed callbacks, modifiers, font, theme and scrollback", () => {
    const terminal = mount({ xtermTheme: { background: "#000000", foreground: "#ffffff" } });
    const runtime = terminal.runtime();
    runtime.calls.length = 0;
    const onInput = vi.fn();

    terminal.rerender({
      onInput,
      pendingModifiers: { ctrl: false, shift: true, alt: false },
      fontFamily: "Menlo",
      fontSize: 15,
      xtermTheme: { background: "#ffffff", foreground: "#000000" },
      scrollbackLines: 5000,
    });

    expect(h.runtimes).toHaveLength(1);
    expect(runtime.callbacks.onInput).toBe(onInput);
    expect(runtime.pendingModifiers).toEqual({ ctrl: false, shift: true, alt: false });
    expect(callsTo(runtime, "setFont")).toEqual([{ fontFamily: "Menlo", fontSize: 15 }]);
    expect(callsTo(runtime, "setTheme")).toEqual([
      { theme: { background: "#ffffff", foreground: "#000000" } },
    ]);
    expect(callsTo(runtime, "setScrollback")).toEqual([{ lines: 5000 }]);
  });

  it("does not reapply a theme object whose colours are unchanged", () => {
    const terminal = mount({ xtermTheme: { background: "#000000", foreground: "#ffffff" } });
    const runtime = terminal.runtime();
    runtime.calls.length = 0;
    terminal.rerender({ xtermTheme: { background: "#000000", foreground: "#ffffff" } });
    expect(callsTo(runtime, "setTheme")).toEqual([]);
  });

  it("forwards output, restore, snapshot, clear, blur and find calls to the runtime", () => {
    const terminal = mount();
    const runtime = terminal.runtime();
    runtime.calls.length = 0;
    const bytes = new Uint8Array([104, 105]);
    const state = { rows: 1, cols: 1 } as TerminalState;

    terminal.handle().writeOutput(bytes);
    terminal.handle().restoreOutput(bytes);
    terminal.handle().restoreOutput(bytes, { rows: 30, cols: 100 });
    terminal.handle().renderSnapshot(state);
    terminal.handle().clear();
    terminal.handle().blur();
    terminal.handle().find?.setWidgetSize({ width: 10, height: 20 });
    terminal.handle().find?.search("needle", "next");
    terminal.handle().find?.clear();

    expect(runtime.calls).toEqual([
      ["write", { data: bytes }],
      ["restoreOutput", { data: bytes }],
      ["restoreOutput", { data: bytes, rows: 30, cols: 100 }],
      ["renderSnapshot", { state }],
      ["clear"],
      ["blur"],
      ["find.setWidgetSize", { width: 10, height: 20 }],
      ["find.search", { query: "needle", direction: "next" }],
      ["find.clear"],
    ]);
  });

  it("claims the size on request and also focuses when showing the keyboard", () => {
    const terminal = mount();
    const runtime = terminal.runtime();
    runtime.calls.length = 0;
    terminal.handle().claimSize();
    expect(runtime.calls).toEqual([["resize", { forceClaim: true, shouldClaim: true }]]);

    runtime.calls.length = 0;
    terminal.handle().showKeyboard();
    expect(runtime.calls).toEqual([["resize", { forceClaim: true, shouldClaim: true }], ["focus"]]);
  });

  it("pastes as plain input or bracketed, by the terminal's input mode", async () => {
    const onInput = vi.fn();
    const terminal = mount({ onInput });
    terminal.handle().paste("");
    expect(onInput).not.toHaveBeenCalled();

    terminal.handle().paste("echo hi");
    expect(onInput).toHaveBeenLastCalledWith("echo hi");

    terminal.runtime().bracketedPaste = true;
    terminal.handle().paste("echo hi");
    expect(onInput).toHaveBeenLastCalledWith("\u001b[200~echo hi\u001b[201~");

    // The web terminal copies through the browser selection, not this handle.
    await expect(terminal.handle().copySelection({ writeText: vi.fn() })).resolves.toBe("");
  });

  it("claims the size and focuses the terminal for a focus request", () => {
    const terminal = mount();
    const runtime = terminal.runtime();
    runtime.calls.length = 0;
    terminal.rerender({ focusRequestToken: 1 });
    expect(runtime.calls).toEqual([["resize", { forceClaim: true, shouldClaim: true }], ["focus"]]);
    expect(terminal.root().contains(document.activeElement)).toBe(true);
  });

  it("re-measures without claiming for a resize request", () => {
    const terminal = mount();
    const runtime = terminal.runtime();
    runtime.calls.length = 0;
    terminal.rerender({ resizeRequestToken: 2 });
    expect(runtime.calls).toEqual([["resize", { forceClaim: false, shouldClaim: false }]]);
  });

  it("reports focus and focuses the runtime on pointer down", () => {
    const onFocus = vi.fn();
    const terminal = mount({ onFocus });
    terminal.runtime().calls.length = 0;
    fireEvent.pointerDown(terminal.root());
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(terminal.runtime().calls).toEqual([["focus"]]);
  });

  describe("context menu", () => {
    it("opens the desktop terminal menu with the selection state", () => {
      const showContextMenu = vi.fn(async () => {});
      Object.assign(window, { paseoDesktop: { menu: { showContextMenu } } });
      const terminal = mount();

      const first = fireEvent.contextMenu(terminal.root());
      expect(first).toBe(false);
      expect(showContextMenu).toHaveBeenLastCalledWith({ kind: "terminal", hasSelection: false });

      vi.spyOn(window, "getSelection").mockReturnValue({
        toString: () => "selected text",
      } as Selection);
      fireEvent.contextMenu(terminal.root());
      expect(showContextMenu).toHaveBeenLastCalledWith({ kind: "terminal", hasSelection: true });
    });

    it("suppresses the browser menu outside the desktop app", () => {
      const terminal = mount();
      expect(fireEvent.contextMenu(terminal.root())).toBe(false);
    });
  });

  describe("swipe gestures", () => {
    function pointer(type: string, x: number, y: number, init: PointerEventInit = {}) {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
      });
      Object.assign(event, { pointerId: 1, isPrimary: true, ...init });
      return event;
    }

    function swipe(root: HTMLElement, points: [number, number][]) {
      const [start, ...rest] = points;
      root.dispatchEvent(pointer("pointerdown", start![0], start![1]));
      return rest.map(([x, y]) => {
        const event = pointer("pointermove", x, y);
        root.dispatchEvent(event);
        return event;
      });
    }

    it("fires one horizontal swipe per gesture in the direction of travel", () => {
      const onSwipeLeft = vi.fn();
      const onSwipeRight = vi.fn();
      const terminal = mount({ swipeGesturesEnabled: true, onSwipeLeft, onSwipeRight });
      const root = terminal.root();

      const moves = swipe(root, [
        [100, 100],
        [110, 100],
        [130, 102],
        [180, 102],
      ]);
      expect(onSwipeRight).toHaveBeenCalledTimes(1);
      expect(onSwipeLeft).not.toHaveBeenCalled();
      // Only the move that triggered the swipe is consumed.
      expect(moves.map((event) => event.defaultPrevented)).toEqual([false, true, false]);
      root.dispatchEvent(pointer("pointerup", 180, 102));

      swipe(root, [
        [200, 100],
        [170, 100],
      ]);
      expect(onSwipeLeft).toHaveBeenCalledTimes(1);
    });

    it("leaves vertical scrolls and diagonal moves alone", () => {
      const onSwipeLeft = vi.fn();
      const onSwipeRight = vi.fn();
      const terminal = mount({ swipeGesturesEnabled: true, onSwipeLeft, onSwipeRight });
      const root = terminal.root();

      // A vertical move cancels the gesture, so the later horizontal travel is ignored.
      swipe(root, [
        [100, 100],
        [104, 140],
        [200, 140],
      ]);
      root.dispatchEvent(pointer("pointercancel", 200, 140));
      // Not dominant enough horizontally.
      swipe(root, [
        [100, 100],
        [124, 121],
      ]);
      expect(onSwipeLeft).not.toHaveBeenCalled();
      expect(onSwipeRight).not.toHaveBeenCalled();
    });

    it("tracks only the primary pointer that started the gesture", () => {
      const onSwipeRight = vi.fn();
      const terminal = mount({ swipeGesturesEnabled: true, onSwipeRight });
      const root = terminal.root();

      root.dispatchEvent(pointer("pointerdown", 100, 100, { isPrimary: false, pointerId: 7 }));
      root.dispatchEvent(pointer("pointermove", 200, 100, { pointerId: 7 }));
      expect(onSwipeRight).not.toHaveBeenCalled();

      root.dispatchEvent(pointer("pointerdown", 100, 100));
      root.dispatchEvent(pointer("pointermove", 200, 100, { pointerId: 2 }));
      root.dispatchEvent(pointer("pointerup", 200, 100, { pointerId: 2 }));
      root.dispatchEvent(pointer("pointercancel", 200, 100, { pointerId: 2 }));
      expect(onSwipeRight).not.toHaveBeenCalled();
      // The original pointer is still tracked after the other pointer lifted.
      root.dispatchEvent(pointer("pointermove", 200, 100));
      expect(onSwipeRight).toHaveBeenCalledTimes(1);
    });

    it("ignores swipes unless they are enabled", () => {
      const onSwipeRight = vi.fn();
      const terminal = mount({ onSwipeRight });
      swipe(terminal.root(), [
        [100, 100],
        [200, 100],
      ]);
      expect(onSwipeRight).not.toHaveBeenCalled();
    });
  });

  describe("file drops", () => {
    function overlay(root: HTMLElement): HTMLElement {
      return root.lastElementChild as HTMLElement;
    }

    it("highlights while files hover and fades out when the drag stops reporting", () => {
      vi.useFakeTimers();
      const terminal = mount();
      const root = terminal.root();
      expect(overlay(root).style.opacity).toBe("0");

      expect(fireEvent.dragEnter(root, fileDrag())).toBe(false);
      expect(overlay(root).style.opacity).toBe("1");

      const init = fileDrag();
      expect(fireEvent.dragOver(root, init)).toBe(false);
      expect(init.dataTransfer.dropEffect).toBe("copy");

      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(overlay(root).style.opacity).toBe("0");
    });

    it("ignores drags that carry no files", () => {
      const onInput = vi.fn();
      const terminal = mount({ onInput });
      const root = terminal.root();
      const textDrag = { dataTransfer: { types: ["text/plain"], files: [] } };
      expect(fireEvent.dragEnter(root, textDrag)).toBe(true);
      expect(fireEvent.dragOver(root, textDrag)).toBe(true);
      expect(fireEvent.drop(root, textDrag)).toBe(true);
      expect(fireEvent.dragLeave(root, textDrag)).toBe(true);
      expect(overlay(root).style.opacity).toBe("0");
      expect(onInput).not.toHaveBeenCalled();
    });

    it("types the shell-quoted paths of dropped files and focuses the terminal", () => {
      const onInput = vi.fn();
      const terminal = mount({ onInput });
      const root = terminal.root();
      terminal.runtime().calls.length = 0;
      fireEvent.dragEnter(root, fileDrag());

      const dropped = fireEvent.drop(
        root,
        fileDrag([{ path: "/tmp/my file.txt" }, { path: "/tmp/it's.txt" }]),
      );
      expect(dropped).toBe(false);
      expect(onInput).toHaveBeenCalledWith("'/tmp/my file.txt' '/tmp/it'\\''s.txt'");
      expect(terminal.runtime().calls).toEqual([["focus"]]);
      expect(overlay(root).style.opacity).toBe("0");
    });

    it("resolves paths through the desktop bridge and quotes them for Windows", () => {
      h.desktopHost = {
        platform: "win32",
        webUtils: { getPathForFile: (file: { name: string }) => `C:\\Users\\me\\${file.name}` },
      };
      const onInput = vi.fn();
      const terminal = mount({ onInput });
      fireEvent.drop(terminal.root(), fileDrag([{ name: "my notes.txt" }, { name: "a.txt" }]));
      expect(onInput).toHaveBeenCalledWith('"C:\\Users\\me\\my notes.txt" C:\\Users\\me\\a.txt');
    });

    it("sends nothing when the dropped files expose no path", () => {
      const onInput = vi.fn();
      const terminal = mount({ onInput });
      terminal.runtime().calls.length = 0;
      fireEvent.drop(terminal.root(), fileDrag([{ name: "a.txt" }]));
      expect(onInput).not.toHaveBeenCalled();
      expect(terminal.runtime().calls).toEqual([]);
    });

    it("keeps the highlight while moving between children and clears it on leaving", () => {
      const terminal = mount();
      const root = terminal.root();
      fireEvent.dragEnter(root, fileDrag());

      // jsdom has no DragEvent, so the leave is a mouse event carrying the drag payload.
      const leaveTo = (relatedTarget: Element | null) => {
        const event = new MouseEvent("dragleave", {
          bubbles: true,
          cancelable: true,
          relatedTarget,
        });
        Object.defineProperty(event, "dataTransfer", { value: fileDrag().dataTransfer });
        fireEvent(root, event);
      };

      leaveTo(root.firstElementChild);
      expect(overlay(root).style.opacity).toBe("1");

      leaveTo(document.body);
      expect(overlay(root).style.opacity).toBe("0");
    });

    it("clears the highlight when the drag ends elsewhere in the window", () => {
      const terminal = mount();
      const root = terminal.root();
      fireEvent.dragEnter(root, fileDrag());
      expect(overlay(root).style.opacity).toBe("1");
      fireEvent.dragEnd(window);
      expect(overlay(root).style.opacity).toBe("0");

      fireEvent.dragEnter(root, fileDrag());
      fireEvent.drop(window);
      expect(overlay(root).style.opacity).toBe("0");
    });
  });
});
