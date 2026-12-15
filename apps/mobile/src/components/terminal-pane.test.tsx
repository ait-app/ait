/** @vitest-environment jsdom */
import React, { useImperativeHandle } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalState } from "@ait/protocol/messages";
import { getWorkspaceTerminalSession } from "@/terminal/runtime/workspace-terminal-session";
import type { TerminalEmulatorHandle, TerminalEmulatorProps } from "./terminal-emulator-contract";
import type { TerminalKeyStripProps } from "./terminal-key-strip";
import { TerminalPane } from "./terminal-pane";

interface StreamOptions {
  getPreferredSize: () => { rows: number; cols: number } | null;
  getRestoreOptions: () => unknown;
  onOutput: (input: { terminalId: string; data: Uint8Array }) => void;
  onRestore: (input: {
    terminalId: string;
    data: Uint8Array;
    size?: { rows: number; cols: number };
  }) => void;
  onSnapshot: (input: { terminalId: string; state: TerminalState }) => void;
  onExit: (terminalId: string) => void;
  onStatusChange: (status: { isAttaching: boolean; error: string | null }) => void;
}

interface FakeController {
  options: StreamOptions;
  setTerminal: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}

interface FindProps {
  active: boolean;
  focusTerminal: () => void;
}

const h = vi.hoisted(() => ({
  native: false,
  connected: true,
  hasClient: true,
  features: {} as Record<string, boolean>,
  compact: false,
  appVisible: true,
  retainedActive: true,
  mobileTarget: "agent",
  client: {
    sendTerminalInput: vi.fn(),
    getDirectorySuggestions: vi.fn(),
  },
  setFocusedTerminalId: vi.fn(),
  showMobileAgentList: vi.fn(),
  blockGestures: vi.fn(),
  emulator: null as TerminalEmulatorProps | null,
  handle: {
    writeOutput: vi.fn(),
    restoreOutput: vi.fn(),
    renderSnapshot: vi.fn(),
    paste: vi.fn(),
    copySelection: vi.fn(async (_clipboard?: { writeText: (text: string) => Promise<void> }) => ""),
    clear: vi.fn(),
    claimSize: vi.fn(),
    showKeyboard: vi.fn(),
    blur: vi.fn(),
  },
  keyStrip: null as TerminalKeyStripProps | null,
  find: null as FindProps | null,
  findHandle: { open: vi.fn(), update: vi.fn(), reset: vi.fn() },
  controllers: [] as FakeController[],
  keyboardReaction: null as ((next: number, previous: number | null) => void) | null,
  clipboard: {
    hasStringAsync: vi.fn(async () => true),
    getStringAsync: vi.fn(async () => "from clipboard"),
    setStringAsync: vi.fn(async () => true),
  },
  classify: vi.fn(),
  fetchResolution: vi.fn(),
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("expo-clipboard", () => h.clipboard);
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: {
      useLegacyTerminalRenderer: false,
      monoFontFamily: "  Fira Code ",
      terminalScrollbackLines: 2000,
      codeFontSize: 13,
    },
  }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => (h.hasClient ? h.client : null),
  useHostRuntimeIsConnected: () => h.connected,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: <T,>(select: (state: unknown) => T) =>
    select({
      sessions: { "host-1": { serverInfo: { features: h.features } } },
      setFocusedTerminalId: h.setFocusedTerminalId,
    }),
}));
vi.mock("@/stores/panel-store", () => ({
  usePanelStore: <T,>(select: (state: unknown) => T) =>
    select({ mobilePanel: { target: h.mobileTarget }, showMobileAgentList: h.showMobileAgentList }),
}));
vi.mock("@/constants/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/platform")>();
  return {
    ...actual,
    get isNative() {
      return h.native;
    },
  };
});
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => h.compact }));
vi.mock("@/keyboard/shift", () => ({
  useKeyboardShiftStyle: () => ({ shift: { value: 0 }, style: {} }),
}));
vi.mock("@/hooks/use-app-visible", () => ({ useAppActivelyVisible: () => h.appVisible }));
vi.mock("@/hooks/use-retained-panel-active", () => ({
  useRetainedPanelActive: () => h.retainedActive,
}));
vi.mock("@/mobile-panels/provider", () => ({ useBlockMobilePanelOpenGestures: h.blockGestures }));
// The keyboard height is a UI-thread shared value; the test reports its changes directly.
vi.mock("react-native-reanimated", async () => ({
  default: { View: (await import("react-native")).View },
  useAnimatedReaction: (
    _prepare: () => number,
    react: (next: number, previous: number | null) => void,
  ) => {
    h.keyboardReaction = react;
  },
  runOnJS: <T,>(callback: T) => callback,
}));
vi.mock("@/terminal/find", () => ({
  TerminalFind: (props: FindProps & { ref: React.Ref<typeof h.findHandle> }) => {
    h.find = props;
    useImperativeHandle(props.ref, () => h.findHandle, []);
    return null;
  },
}));
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => null }));
vi.mock("./terminal-key-strip", () => ({
  TerminalKeyStrip: (props: TerminalKeyStripProps) => {
    h.keyStrip = props;
    return <div data-testid="key-strip" />;
  },
}));
vi.mock("@/terminal/runtime/terminal-stream-controller", () => ({
  TerminalStreamController: class implements FakeController {
    setTerminal = vi.fn();
    dispose = vi.fn();
    constructor(public options: StreamOptions) {
      h.controllers.push(this);
    }
  },
}));
vi.mock("./terminal-emulator", () => ({
  default: (props: TerminalEmulatorProps) => {
    h.emulator = props;
    useImperativeHandle(props.ref, () => h.handle as unknown as TerminalEmulatorHandle, []);
    return <div data-testid="emulator" />;
  },
}));
vi.mock("@/assistant-file-links/resolver", () => ({
  classifyForResolution: h.classify,
  fetchDaemonResolution: h.fetchResolution,
}));

let cwdCounter = 0;
let cwd = "/repo";

type Extra = Partial<React.ComponentProps<typeof TerminalPane>>;

function mount(props: Extra = {}) {
  const onOpenFileExplorer = vi.fn();
  const onOpenWorkspaceFile = vi.fn();
  const element = (extra: Extra) => (
    <TerminalPane
      serverId="host-1"
      cwd={cwd}
      terminalId="term-1"
      isWorkspaceFocused
      isPaneFocused
      onOpenFileExplorer={onOpenFileExplorer}
      onOpenWorkspaceFile={onOpenWorkspaceFile}
      {...props}
      {...extra}
    />
  );
  const view = render(element({}));
  return {
    onOpenFileExplorer,
    onOpenWorkspaceFile,
    rerender: (extra: Extra = {}) => view.rerender(element(extra)),
    unmount: () => view.unmount(),
  };
}

function streamKey(terminalId = "term-1"): string {
  return `host-1:${cwd}:${terminalId}`;
}

function emulator(): TerminalEmulatorProps {
  return h.emulator!;
}

function controller(): FakeController {
  return h.controllers.at(-1)!;
}

function rendererReady(terminalId = "term-1", isReady = true) {
  act(() => emulator().onRendererReadyChange?.({ streamKey: streamKey(terminalId), isReady }));
}

/** Mounts a connected pane whose renderer has reported ready. */
function mountReady(props: Extra = {}) {
  const pane = mount(props);
  rendererReady(props.terminalId);
  return pane;
}

async function input(data: string) {
  await act(async () => {
    await emulator().onInput?.(data);
  });
}

function sentInputs(): unknown[] {
  return h.client.sendTerminalInput.mock.calls;
}

function resize(request: Parameters<NonNullable<TerminalEmulatorProps["onResize"]>>[0]) {
  act(() => {
    void emulator().onResize?.(request);
    vi.advanceTimersByTime(100);
  });
}

const SNAPSHOT = { rows: 2, cols: 2, grid: [], scrollback: [] } as unknown as TerminalState;

beforeEach(() => {
  vi.useFakeTimers();
  cwdCounter += 1;
  cwd = `/repo-${cwdCounter}`;
  h.native = false;
  h.connected = true;
  h.hasClient = true;
  h.features = { "terminal-input-mode-replay": true };
  h.compact = false;
  h.appVisible = true;
  h.retainedActive = true;
  h.mobileTarget = "agent";
  h.emulator = null;
  h.keyStrip = null;
  h.find = null;
  h.controllers.length = 0;
  h.keyboardReaction = null;
  vi.clearAllMocks();
  h.clipboard.hasStringAsync.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("terminal pane stream", () => {
  it("passes the terminal's settings to the emulator", () => {
    mount();
    expect(emulator()).toMatchObject({
      streamKey: streamKey(),
      supportsTerminalInputModeReplay: true,
      scrollbackLines: 2000,
      fontFamily: "Fira Code",
      fontSize: 13,
      swipeGesturesEnabled: false,
      pendingModifiers: { ctrl: false, shift: false, alt: false },
    });
  });

  it("subscribes to the terminal only once its renderer is ready", () => {
    mount();
    expect(h.controllers).toHaveLength(1);
    expect(controller().setTerminal).toHaveBeenLastCalledWith({ terminalId: null });
    expect(screen.getByTestId("terminal-attach-loading")).toBeTruthy();

    rendererReady();
    expect(controller().setTerminal).toHaveBeenLastCalledWith({ terminalId: "term-1" });
    expect(screen.queryByTestId("terminal-attach-loading")).toBeNull();
  });

  it("detaches while the workspace is in the background", () => {
    const pane = mountReady();
    pane.rerender({ isWorkspaceFocused: false });
    expect(controller().setTerminal).toHaveBeenLastCalledWith({ terminalId: null });
  });

  it("writes output and restore frames of the current terminal only", () => {
    mountReady();
    const data = new Uint8Array([1, 2]);
    act(() => {
      controller().options.onOutput({ terminalId: "term-1", data });
      controller().options.onOutput({ terminalId: "term-2", data });
      controller().options.onRestore({ terminalId: "term-1", data });
      controller().options.onRestore({ terminalId: "term-2", data });
    });
    expect(h.handle.writeOutput.mock.calls).toEqual([[data]]);
    expect(h.handle.restoreOutput.mock.calls).toEqual([[data, undefined]]);
  });

  it("restores a screen at the size the daemon announced without sending a resize", () => {
    mountReady();
    h.client.sendTerminalInput.mockClear();
    const data = new Uint8Array([1, 2]);
    const size = { rows: 30, cols: 100 };
    act(() => {
      controller().options.onRestore({ terminalId: "term-1", data, size });
    });
    expect(h.handle.restoreOutput.mock.calls).toEqual([[data, size]]);
    expect(h.client.sendTerminalInput).not.toHaveBeenCalled();
  });

  it("caches snapshots per terminal and drops them on restore or exit", () => {
    mountReady();
    const session = getWorkspaceTerminalSession({ scopeKey: `host-1:${cwd}` });
    act(() => {
      controller().options.onSnapshot({ terminalId: "term-1", state: SNAPSHOT });
      controller().options.onSnapshot({ terminalId: "term-2", state: SNAPSHOT });
    });
    expect(h.handle.renderSnapshot.mock.calls).toEqual([[SNAPSHOT]]);
    expect(session.snapshots.get({ terminalId: "term-2" })).toBe(SNAPSHOT);

    act(() => controller().options.onRestore({ terminalId: "term-2", data: new Uint8Array() }));
    expect(session.snapshots.get({ terminalId: "term-2" })).toBeNull();

    act(() => {
      controller().options.onExit("term-2");
      controller().options.onExit("term-1");
    });
    expect(session.snapshots.get({ terminalId: "term-1" })).toBeNull();
    // Only the terminal on screen is cleared.
    expect(h.handle.clear).toHaveBeenCalledTimes(1);
  });

  it("starts from the cached snapshot and replays it when the renderer becomes ready", () => {
    getWorkspaceTerminalSession({ scopeKey: `host-1:${cwd}` }).snapshots.set({
      terminalId: "term-1",
      state: SNAPSHOT,
    });
    mount();
    expect(emulator().initialSnapshot).toBe(SNAPSHOT);
    rendererReady();
    expect(h.handle.renderSnapshot).toHaveBeenCalledWith(SNAPSHOT);
  });

  it("shows attach progress and stream errors", () => {
    mountReady();
    act(() => controller().options.onStatusChange({ isAttaching: true, error: null }));
    expect(screen.getByTestId("terminal-attach-loading")).toBeTruthy();

    act(() =>
      controller().options.onStatusChange({ isAttaching: false, error: "Terminal exited" }),
    );
    expect(screen.queryByTestId("terminal-attach-loading")).toBeNull();
    expect(screen.getByText("Terminal exited")).toBeTruthy();
  });

  it("asks the host for a visible-snapshot restore at the measured size when it owns the size", () => {
    h.features = { "terminal-restore-modes": true };
    mountReady();
    expect(controller().options.getPreferredSize()).toBeNull();
    resize({ rows: 24, cols: 80, shouldClaim: true });
    expect(controller().options.getPreferredSize()).toEqual({ rows: 24, cols: 80 });
    expect(controller().options.getRestoreOptions()).toMatchObject({
      mode: "visible-snapshot",
      size: { rows: 24, cols: 80 },
    });
  });

  it("offers no preferred size while its pane is not the focused one", () => {
    h.features = { "terminal-restore-modes": true };
    mountReady({ isPaneFocused: false });
    resize({ rows: 24, cols: 80, shouldClaim: true });
    expect(controller().options.getPreferredSize()).toBeNull();
    expect(controller().options.getRestoreOptions()).toEqual(
      expect.not.objectContaining({ size: expect.anything() }),
    );
  });

  it("blurs the terminal and shows the disconnected state when the host drops", () => {
    const pane = mountReady();
    const first = controller();
    h.connected = false;
    pane.rerender();
    expect(screen.getByTestId("terminal-host-disconnected")).toBeTruthy();
    expect(h.handle.blur).toHaveBeenCalled();
    expect(first.dispose).toHaveBeenCalled();
    // The emulator stays mounted so a reconnect does not flash.
    expect(screen.getByTestId("emulator")).toBeTruthy();

    h.connected = true;
    pane.rerender();
    expect(h.controllers).toHaveLength(2);
    expect(screen.queryByTestId("terminal-host-disconnected")).toBeNull();
  });
});

describe("terminal pane input", () => {
  it("sends typed data to the terminal and ignores empty input", async () => {
    mountReady();
    await input("");
    await input("ls\r");
    expect(sentInputs()).toEqual([["term-1", { type: "input", data: "ls\r" }]]);
  });

  it("shows a shared terminal without sending input, queued keys or size claims", async () => {
    h.compact = true;
    h.features = { "terminal-restore-modes": true };
    const pane = mountReady({ readOnly: true });
    expect(h.keyStrip).toBeFalsy();
    await input("echo hello");
    resize({ rows: 20, cols: 80, shouldClaim: true });
    act(() => {
      void emulator().onTerminalKey?.({
        key: "Enter",
        ctrl: false,
        alt: false,
        shift: false,
        meta: false,
      });
      vi.advanceTimersByTime(100); // virtual time
    });
    expect(sentInputs()).toEqual([]);
    expect(controller().options.getPreferredSize()).toBeNull();
    expect(controller().options.getRestoreOptions()).not.toHaveProperty("size");
    expect(h.handle.claimSize).not.toHaveBeenCalled();
    pane.rerender({ readOnly: false });
    expect(h.handle.claimSize).toHaveBeenCalledOnce();
    await input("pwd");
    expect(sentInputs()).toEqual([["term-1", { type: "input", data: "pwd" }]]);
  });

  it("drops input while the host is disconnected", async () => {
    h.connected = false;
    mount();
    await input("ls");
    act(() => {
      void emulator().onTerminalKey?.({
        key: "Enter",
        ctrl: false,
        shift: false,
        alt: false,
        meta: false,
      });
    });
    expect(sentInputs()).toEqual([]);
  });

  it("encodes special keys for the terminal's current cursor-key mode", () => {
    mountReady();
    const arrowUp = { key: "ArrowUp", ctrl: false, shift: false, alt: false, meta: false };
    act(() => {
      void emulator().onTerminalKey?.(arrowUp);
    });
    expect(sentInputs().at(-1)).toEqual(["term-1", { type: "input", data: "\u001b[A" }]);

    act(() => {
      void emulator().onInputModeChange?.({ applicationCursorKeys: true } as never);
      void emulator().onTerminalKey?.(arrowUp);
    });
    expect(sentInputs().at(-1)).toEqual(["term-1", { type: "input", data: "\u001bOA" }]);
  });

  it("applies a pending Ctrl from the key strip to the next typed character, once", async () => {
    h.compact = true;
    mountReady();
    const focusToken = emulator().focusRequestToken ?? 0;
    act(() => h.keyStrip?.onToggleModifier("ctrl"));
    expect(emulator().pendingModifiers).toEqual({ ctrl: true, shift: false, alt: false });
    expect(h.keyStrip?.modifiers.ctrl).toBe(true);
    expect(emulator().focusRequestToken).toBe(focusToken + 1);

    await input("c");
    expect(sentInputs()).toEqual([["term-1", { type: "input", data: "\u0003" }]]);
    expect(emulator().pendingModifiers).toEqual({ ctrl: false, shift: false, alt: false });

    await input("c");
    expect(sentInputs().at(-1)).toEqual(["term-1", { type: "input", data: "c" }]);
  });

  it("clears a pending modifier that cannot apply and sends the data as typed", async () => {
    h.compact = true;
    mountReady();
    act(() => h.keyStrip?.onToggleModifier("alt"));
    await input("pasted text");
    expect(sentInputs()).toEqual([["term-1", { type: "input", data: "pasted text" }]]);
    expect(emulator().pendingModifiers).toEqual({ ctrl: false, shift: false, alt: false });
  });

  it("toggles a modifier off again and lets the emulator consume it", () => {
    h.compact = true;
    mountReady();
    act(() => h.keyStrip?.onToggleModifier("shift"));
    act(() => h.keyStrip?.onToggleModifier("shift"));
    expect(emulator().pendingModifiers).toEqual({ ctrl: false, shift: false, alt: false });

    act(() => h.keyStrip?.onToggleModifier("ctrl"));
    act(() => {
      void emulator().onPendingModifiersConsumed?.();
    });
    expect(emulator().pendingModifiers).toEqual({ ctrl: false, shift: false, alt: false });
  });

  it("sends virtual keys with the pending modifiers and refocuses the terminal", () => {
    h.compact = true;
    mountReady();
    act(() => h.keyStrip?.onSendKey("Escape"));
    expect(sentInputs()).toEqual([["term-1", { type: "input", data: "\u001b" }]]);

    act(() => h.keyStrip?.onToggleModifier("shift"));
    const focusToken = emulator().focusRequestToken ?? 0;
    act(() => h.keyStrip?.onSendKey("Tab"));
    expect(sentInputs().at(-1)).toEqual(["term-1", { type: "input", data: "\u001b[Z" }]);
    expect(emulator().pendingModifiers).toEqual({ ctrl: false, shift: false, alt: false });
    expect(emulator().focusRequestToken).toBe(focusToken + 1);
  });
});

describe("terminal pane size", () => {
  it("debounces a measured size and claims it for the focused, presented terminal", () => {
    mountReady();
    act(() => {
      void emulator().onResize?.({ rows: 24.9, cols: 80.4, shouldClaim: true });
      void emulator().onResize?.({ rows: 30.2, cols: 100.7, shouldClaim: true });
    });
    expect(sentInputs()).toEqual([]);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(sentInputs()).toEqual([
      ["term-1", { type: "resize", rows: 30, cols: 100, intent: "claim" }],
    ]);
  });

  it("ignores empty measurements and does not resend an unchanged claim", () => {
    mountReady();
    resize({ rows: 0, cols: 80, shouldClaim: true });
    resize({ rows: 24, cols: -1, shouldClaim: true });
    expect(sentInputs()).toEqual([]);

    resize({ rows: 24, cols: 80, shouldClaim: true });
    resize({ rows: 24, cols: 80, shouldClaim: true });
    expect(sentInputs()).toHaveLength(1);

    resize({ rows: 24, cols: 80, shouldClaim: true, forceClaim: true });
    expect(sentInputs()).toHaveLength(2);
  });

  it("does not claim the size for a pane that is not focused or not visible", () => {
    const pane = mountReady({ isPaneFocused: false });
    resize({ rows: 24, cols: 80, shouldClaim: true });
    expect(sentInputs()).toEqual([]);

    h.appVisible = false;
    pane.rerender({ isPaneFocused: true });
    resize({ rows: 25, cols: 80, shouldClaim: true });
    expect(sentInputs()).toEqual([]);
  });

  it("sends passive size updates only to hosts that track size ownership", () => {
    const pane = mountReady();
    resize({ rows: 24, cols: 80, shouldClaim: false });
    expect(sentInputs()).toEqual([]);

    h.features = { "terminal-size-ownership": true };
    pane.rerender();
    resize({ rows: 26, cols: 80, shouldClaim: false });
    expect(sentInputs()).toEqual([
      ["term-1", { type: "resize", rows: 26, cols: 80, intent: "update" }],
    ]);
  });

  it("claims the size when the renderer becomes ready in the focused pane", () => {
    mount();
    expect(h.handle.claimSize).not.toHaveBeenCalled();
    const token = emulator().resizeRequestToken ?? 0;
    rendererReady();
    expect(h.handle.claimSize).toHaveBeenCalledTimes(1);
    expect(emulator().resizeRequestToken).toBe(token + 1);

    // The claim is settled by the resize it triggers and is not requested again.
    resize({ rows: 24, cols: 80, shouldClaim: true });
    rendererReady();
    expect(h.handle.claimSize).toHaveBeenCalledTimes(1);
  });

  it("reclaims the size and records the focused terminal when the emulator gains focus", () => {
    mountReady();
    resize({ rows: 24, cols: 80, shouldClaim: true });
    h.handle.claimSize.mockClear();

    act(() => {
      void emulator().onFocus?.();
    });
    expect(h.setFocusedTerminalId).toHaveBeenCalledWith("host-1", "term-1");
    expect(h.handle.claimSize).toHaveBeenCalledTimes(1);
    // The same size is sent again because this client took the terminal back.
    resize({ rows: 24, cols: 80, shouldClaim: true });
    expect(sentInputs()).toHaveLength(2);
  });

  it("does not record focus for a terminal in an unfocused pane", () => {
    mountReady({ isPaneFocused: false });
    act(() => {
      void emulator().onFocus?.();
    });
    expect(h.setFocusedTerminalId).not.toHaveBeenCalled();
  });
});

describe("terminal pane focus and keyboard", () => {
  it("focuses the terminal of the focused pane on desktop, once per terminal", () => {
    const pane = mount();
    expect(emulator().focusRequestToken).toBe(1);
    pane.rerender();
    expect(emulator().focusRequestToken).toBe(1);

    pane.rerender({ terminalId: "term-2" });
    expect(emulator().focusRequestToken).toBe(2);
  });

  it("does not steal focus for an unfocused pane or on a compact layout", () => {
    const pane = mount({ isPaneFocused: false });
    expect(emulator().focusRequestToken).toBe(0);
    pane.unmount();

    h.compact = true;
    mount();
    expect(emulator().focusRequestToken).toBe(0);
  });

  it("hides the key strip on desktop until a software keyboard appears", () => {
    mountReady();
    expect(screen.queryByTestId("key-strip")).toBeNull();

    act(() => h.keyboardReaction?.(300, 0));
    expect(screen.getByTestId("key-strip")).toBeTruthy();
    expect(emulator()).toMatchObject({ keyboardInset: 300, isKeyboardVisible: true });
    expect(h.keyStrip?.isKeyboardVisible).toBe(true);

    act(() => h.keyboardReaction?.(300, 300));
    act(() => h.keyboardReaction?.(0, 300));
    expect(emulator()).toMatchObject({ keyboardInset: 0, isKeyboardVisible: false });
  });

  it("refits repeatedly while the keyboard animates and claims the final size", () => {
    mountReady();
    h.handle.claimSize.mockClear();
    const token = emulator().resizeRequestToken ?? 0;
    act(() => h.keyboardReaction?.(300, 0));
    expect(emulator().resizeRequestToken).toBe(token + 1);

    act(() => {
      vi.advanceTimersByTime(319);
    });
    expect(h.handle.claimSize).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(h.handle.claimSize).toHaveBeenCalledTimes(1);
    expect(emulator().resizeRequestToken).toBe(token + 5);
  });

  it("shows and hides the keyboard from the key strip", () => {
    h.compact = true;
    mountReady();
    act(() => h.keyStrip?.onToggleKeyboard());
    expect(h.handle.showKeyboard).toHaveBeenCalledTimes(1);
    expect(h.keyStrip?.isKeyboardVisible).toBe(true);

    h.handle.blur.mockClear();
    act(() => h.keyStrip?.onToggleKeyboard());
    expect(h.handle.blur).toHaveBeenCalledTimes(1);
    expect(h.keyStrip?.isKeyboardVisible).toBe(false);
  });

  it("pastes the clipboard into the terminal", async () => {
    h.compact = true;
    mountReady();
    await act(async () => {
      h.keyStrip?.onPaste();
    });
    expect(h.handle.paste).toHaveBeenCalledWith("from clipboard");
  });

  it("reports clipboard text to the key strip and treats an unreadable clipboard as empty", async () => {
    h.compact = true;
    mountReady();
    await act(async () => {});
    expect(h.keyStrip?.hasClipboardText).toBe(true);
    cleanup();

    h.clipboard.hasStringAsync.mockRejectedValue(new Error("denied"));
    mountReady();
    await act(async () => {});
    expect(h.keyStrip?.hasClipboardText).toBe(false);
  });

  it("blurs the terminal when a mobile panel covers it", () => {
    h.compact = true;
    const pane = mountReady();
    h.handle.blur.mockClear();
    h.mobileTarget = "agent-list";
    pane.rerender();
    expect(h.handle.blur).toHaveBeenCalledTimes(1);
  });

  it("opens the neighbouring mobile panels on swipe", () => {
    h.compact = true;
    const pane = mountReady();
    expect(emulator().swipeGesturesEnabled).toBe(true);
    h.handle.blur.mockClear();

    act(() => emulator().onSwipeRight?.());
    expect(h.showMobileAgentList).toHaveBeenCalledTimes(1);
    act(() => emulator().onSwipeLeft?.());
    expect(pane.onOpenFileExplorer).toHaveBeenCalledTimes(1);
    expect(h.handle.blur).toHaveBeenCalledTimes(2);
  });

  it("ignores swipes on desktop", () => {
    const pane = mountReady();
    act(() => emulator().onSwipeRight?.());
    act(() => emulator().onSwipeLeft?.());
    expect(h.showMobileAgentList).not.toHaveBeenCalled();
    expect(pane.onOpenFileExplorer).not.toHaveBeenCalled();
  });

  it("blocks panel-opening gestures on mobile while text is selected", () => {
    h.compact = true;
    mountReady();
    expect(h.blockGestures).toHaveBeenLastCalledWith(false);
    act(() => emulator().onSelectionChange?.(true));
    expect(h.blockGestures).toHaveBeenLastCalledWith(true);
  });
});

describe("terminal pane find and links", () => {
  it("activates find for the ready, focused terminal and routes find events to it", () => {
    mount();
    expect(h.find?.active).toBe(false);
    rendererReady();
    expect(h.find?.active).toBe(true);

    act(() => emulator().onFindRequest?.());
    expect(h.findHandle.open).toHaveBeenCalledTimes(1);
    const result = { resultIndex: 1, resultCount: 4 };
    act(() => emulator().onFindResult?.(result as never));
    expect(h.findHandle.update).toHaveBeenCalledWith(result);

    const token = emulator().focusRequestToken ?? 0;
    act(() => h.find?.focusTerminal());
    expect(emulator().focusRequestToken).toBe(token + 1);
  });

  it("resets find when this terminal's renderer goes away", () => {
    mountReady();
    rendererReady("term-9", false);
    expect(h.findHandle.reset).not.toHaveBeenCalled();
    rendererReady("term-1", false);
    expect(h.findHandle.reset).toHaveBeenCalledTimes(1);
    expect(h.find?.active).toBe(false);
  });

  it("resolves a local file link from the workspace without asking the host", async () => {
    const target = { path: `${cwd}/src/a.ts`, line: 3 };
    h.classify.mockReturnValue({ kind: "resolved", value: { kind: "file", target } });
    mountReady();
    await expect(
      emulator().onResolveLocalFileLink?.({ text: "src/a.ts:3" } as never),
    ).resolves.toBe(target);
    expect(h.classify).toHaveBeenCalledWith(
      { href: "src/a.ts:3", text: "src/a.ts:3", sourceType: "inline-code" },
      { workspaceRoot: cwd },
    );

    h.classify.mockReturnValue({ kind: "resolved", value: { kind: "url" } });
    await expect(emulator().onResolveLocalFileLink?.({ text: "x" } as never)).resolves.toBeNull();
    expect(h.fetchResolution).not.toHaveBeenCalled();
  });

  it("asks the host about an ambiguous link and treats a failed lookup as no link", async () => {
    const target = { path: `${cwd}/a.ts` };
    h.classify.mockReturnValue({
      kind: "needs-daemon",
      ambiguousQuery: "a.ts",
      token: "a.ts",
      target: { path: "a.ts" },
    });
    h.fetchResolution.mockResolvedValueOnce(target);
    mountReady();

    await expect(emulator().onResolveLocalFileLink?.({ text: "a.ts" } as never)).resolves.toBe(
      target,
    );
    const request = h.fetchResolution.mock.calls[0]?.[0];
    expect(request).toMatchObject({ ambiguousQuery: "a.ts", token: "a.ts", workspaceRoot: cwd });
    request.getDirectorySuggestions({ query: "a" });
    expect(h.client.getDirectorySuggestions).toHaveBeenCalledWith({ query: "a" });

    h.fetchResolution.mockRejectedValueOnce(new Error("offline"));
    await expect(
      emulator().onResolveLocalFileLink?.({ text: "a.ts" } as never),
    ).resolves.toBeNull();
  });

  it("opens a resolved file link in the requested place", () => {
    const pane = mountReady();
    act(() => {
      void emulator().onOpenLocalFileLink?.({ path: `${cwd}/src/a.ts`, line: 3 } as never, "side");
    });
    expect(pane.onOpenWorkspaceFile).toHaveBeenCalledTimes(1);
    expect(pane.onOpenWorkspaceFile.mock.calls[0]?.[0]).toMatchObject({
      disposition: "side",
      location: { path: `${cwd}/src/a.ts` },
    });
  });
});

describe("terminal pane input before a terminal is chosen", () => {
  function settle() {
    act(() => controller().options.onStatusChange({ isAttaching: true, error: null }));
    act(() => controller().options.onStatusChange({ isAttaching: false, error: null }));
  }

  it("holds what is typed while no terminal is chosen, and never sends it to the next one", async () => {
    const pane = mountReady({ terminalId: "" });
    // More than the 512 entries the hold keeps.
    for (let index = 0; index < 514; index += 1) await input(`k${index}`);
    act(() => {
      void emulator().onTerminalKey?.({
        key: "Enter",
        ctrl: false,
        shift: false,
        alt: false,
        meta: false,
      });
    });
    settle();
    expect(sentInputs()).toEqual([]);

    pane.rerender({ terminalId: "term-1" });
    rendererReady("term-1");
    settle();
    expect(sentInputs()).toEqual([]);

    await input("pwd");
    expect(sentInputs()).toEqual([["term-1", { type: "input", data: "pwd" }]]);
  });
});

describe("terminal pane copy and links without a host", () => {
  it("copies the native selection to the clipboard from the floating action", async () => {
    h.native = true;
    h.handle.copySelection.mockImplementation(async (clipboard) => {
      await clipboard?.writeText("selected text");
      return "selected text";
    });
    mountReady();
    act(() => emulator().onSelectionChange?.(true));

    await act(async () => {
      screen.getByRole("button").click();
    });

    expect(h.clipboard.setStringAsync).toHaveBeenCalledWith("selected text");
  });

  it("does not request terminal focus while the host is unreachable", () => {
    const pane = mountReady();
    h.connected = false;
    pane.rerender();
    const token = emulator().focusRequestToken ?? 0;

    act(() => h.find?.focusTerminal());

    expect(emulator().focusRequestToken).toBe(token);
  });

  it("finds no link target for an ambiguous link without a host client", async () => {
    h.hasClient = false;
    h.classify.mockReturnValue({
      kind: "needs-daemon",
      ambiguousQuery: "a.ts",
      token: "a.ts",
      target: { path: "a.ts" },
    });
    mount();

    await expect(
      emulator().onResolveLocalFileLink?.({ text: "a.ts" } as never),
    ).resolves.toBeNull();
    expect(h.fetchResolution).not.toHaveBeenCalled();
  });

  it("ignores a link target without a path", () => {
    const pane = mountReady();

    act(() => {
      void emulator().onOpenLocalFileLink?.({ path: "  " } as never, "main");
    });

    expect(pane.onOpenWorkspaceFile).not.toHaveBeenCalled();
  });
});
