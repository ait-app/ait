/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalFindResult } from "../runtime/terminal-emulator-runtime";

interface RuntimeCallbacks {
  onFindRequest: () => void;
  onFindResult: (result: TerminalFindResult) => void;
  onInput: (data: string) => void;
  onResize: (input: {
    rows: number;
    cols: number;
    shouldClaim: boolean;
    forceClaim?: boolean;
  }) => void;
  onTerminalKey: (input: {
    key: string;
    ctrl: boolean;
    shift: boolean;
    alt: boolean;
    meta: boolean;
  }) => void;
  onPendingModifiersConsumed: () => void;
  onInputModeChange: (state: unknown) => void;
  onOpenExternalUrl: (url: string) => void;
  onResolveLocalFileLink: (source: unknown) => Promise<unknown>;
  onOpenLocalFileLink: (target: unknown, disposition: "main" | "side") => void;
}

interface FakeRuntime {
  callbacks: RuntimeCallbacks;
  calls: Array<{ method: string; input: unknown }>;
}

const harness = vi.hoisted(() => ({
  runtimes: [] as FakeRuntime[],
  mountError: null as Error | null,
}));

// The bridge is the unit under test: the runtime it drives is replaced with a recorder so each
// inbound message can be matched to the runtime call it must produce.
vi.mock("../runtime/terminal-emulator-runtime", () => {
  class TerminalEmulatorRuntime {
    callbacks = {} as RuntimeCallbacks;
    calls: Array<{ method: string; input: unknown }> = [];
    find = {
      setWidgetSize: (size: unknown) => this.record("find.setWidgetSize", size),
      search: (query: string, direction?: string) =>
        this.record("find.search", { query, direction }),
      clear: () => this.record("find.clear", undefined),
    };
    constructor() {
      harness.runtimes.push(this);
    }
    private record(method: string, input: unknown): void {
      this.calls.push({ method, input });
    }
    setCallbacks(input: { callbacks: RuntimeCallbacks }): void {
      this.callbacks = input.callbacks;
    }
    setPendingModifiers(input: unknown): void {
      this.record("setPendingModifiers", input);
    }
    mount(input: unknown): void {
      if (harness.mountError) throw harness.mountError;
      this.record("mount", input);
    }
    unmount(): void {
      this.record("unmount", undefined);
    }
    write(input: { data: Uint8Array }): void {
      this.record("write", new TextDecoder().decode(input.data));
    }
    restoreOutput(input: { data: Uint8Array }): void {
      this.record("restoreOutput", new TextDecoder().decode(input.data));
    }
    renderSnapshot(input: unknown): void {
      this.record("renderSnapshot", input);
    }
    paste(text: string): void {
      this.record("paste", text);
    }
    clear(): void {
      this.record("clear", undefined);
    }
    focus(input: unknown): void {
      this.record("focus", input);
    }
    blur(): void {
      this.record("blur", undefined);
    }
    resize(input: unknown): void {
      this.record("resize", input);
    }
    setTheme(input: unknown): void {
      this.record("setTheme", input);
    }
    setScrollback(input: unknown): void {
      this.record("setScrollback", input);
    }
    setFont(input: unknown): void {
      this.record("setFont", input);
    }
  }
  return {
    TerminalEmulatorRuntime,
    encodeTerminalOutput: (text: string) => new TextEncoder().encode(text),
  };
});

type Receive = NonNullable<Window["__PASEO_TERMINAL_WEBVIEW_RECEIVE__"]>;
type Inbound = Parameters<Receive>[0];

const NO_MODIFIERS = { ctrl: false, shift: false, alt: false };

let posted: Array<Record<string, unknown>> = [];

function messagesOfType(type: string): Array<Record<string, unknown>> {
  return posted.filter((message) => message.type === type);
}

async function loadBridge(): Promise<{ receive: Receive; root: HTMLDivElement }> {
  await import("./terminal-emulator-webview-entry");
  const receive = window.__PASEO_TERMINAL_WEBVIEW_RECEIVE__;
  const root = document.querySelector<HTMLDivElement>("#terminal-root");
  if (!receive || !root) throw new Error("the webview bridge did not install itself");
  return { receive, root };
}

function mountMessage(streamKey: string, overrides: Partial<Inbound> = {}): Inbound {
  return {
    type: "mount",
    streamKey,
    initialSnapshot: null,
    scrollbackLines: 5_000,
    theme: { background: "#101010" },
    fontFamily: "Menlo",
    fontSize: 14,
    pendingModifiers: NO_MODIFIERS,
    swipeGesturesEnabled: false,
    ...overrides,
  } as Inbound;
}

function runtimeAt(index: number): FakeRuntime {
  const runtime = harness.runtimes[index];
  if (!runtime) throw new Error(`no runtime was created at index ${index}`);
  return runtime;
}

function callsOf(runtime: FakeRuntime, method: string): unknown[] {
  return runtime.calls.filter((call) => call.method === method).map((call) => call.input);
}

function pointer(
  target: Element,
  type: string,
  init: { x: number; y: number; pointerId?: number; isPrimary?: boolean },
): MouseEvent {
  // jsdom has no PointerEvent; the bridge only reads these fields.
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.x,
    clientY: init.y,
  });
  Object.defineProperty(event, "pointerId", { value: init.pointerId ?? 1 });
  Object.defineProperty(event, "isPrimary", { value: init.isPrimary ?? true });
  target.dispatchEvent(event);
  return event;
}

interface TouchPoint {
  identifier: number;
  clientX: number;
  clientY: number;
}

function touchList(points: TouchPoint[]): unknown {
  return Object.assign([...points], { item: (index: number) => points[index] ?? null });
}

function touch(
  target: Element,
  type: string,
  input: { touches?: TouchPoint[]; changedTouches?: TouchPoint[] },
): void {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "touches", { value: touchList(input.touches ?? []) });
  Object.defineProperty(event, "changedTouches", { value: touchList(input.changedTouches ?? []) });
  target.dispatchEvent(event);
}

describe("terminal webview bridge", () => {
  beforeEach(() => {
    vi.resetModules();
    harness.runtimes = [];
    harness.mountError = null;
    posted = [];
    window.ReactNativeWebView = {
      postMessage: (data: string) => {
        posted.push(JSON.parse(data) as Record<string, unknown>);
      },
    };
  });

  afterEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    document.body.removeAttribute("style");
    document.documentElement.removeAttribute("style");
    window.ReactNativeWebView = undefined;
    window.__PASEO_TERMINAL_WEBVIEW_RECEIVE__ = undefined;
    window.__PASEO_TERMINAL_WEBVIEW_BLUR__ = undefined;
  });

  it("builds the terminal surface and announces the bridge once it can receive messages", async () => {
    const { root } = await loadBridge();

    expect(root.dataset.terminalScrollbarRoot).toBe("true");
    expect(root.querySelector("#terminal-host")).not.toBeNull();
    expect(root.parentElement).toBe(document.body);
    expect(document.head.querySelector("style")?.textContent).toContain(
      "--paseo-terminal-background",
    );
    expect(posted).toEqual([{ type: "bridgeReady" }]);
    expect(harness.runtimes).toHaveLength(0);
  });

  it("stays silent when no native host is listening", async () => {
    window.ReactNativeWebView = undefined;

    const { receive } = await loadBridge();
    receive(mountMessage("stream-1"));

    expect(posted).toEqual([]);
    expect(callsOf(runtimeAt(0), "mount")).toHaveLength(1);
  });

  it("mounts the runtime on the terminal surface with the requested settings", async () => {
    const { receive, root } = await loadBridge();
    const host = root.querySelector("#terminal-host");
    const pendingModifiers = { ctrl: true, shift: false, alt: false };
    const snapshot = { rows: 2, cols: 4, grid: [], scrollback: [], cursor: { row: 0, col: 0 } };

    receive(
      mountMessage("stream-1", {
        initialSnapshot: snapshot,
        pendingModifiers,
      } as Partial<Inbound>),
    );

    const runtime = runtimeAt(0);
    expect(callsOf(runtime, "setPendingModifiers")).toEqual([{ pendingModifiers }]);
    expect(callsOf(runtime, "mount")).toEqual([
      {
        root,
        host,
        initialSnapshot: snapshot,
        scrollback: 5_000,
        theme: { background: "#101010" },
        fontFamily: "Menlo",
        fontSize: 14,
      },
    ]);
    expect(messagesOfType("rendererReady")).toEqual([
      { type: "rendererReady", streamKey: "stream-1", isReady: true },
    ]);
  });

  it("paints the page with the theme background and falls back to the default one", async () => {
    const { receive, root } = await loadBridge();
    const host = root.querySelector<HTMLDivElement>("#terminal-host");

    receive(mountMessage("stream-1", { theme: { background: "rgb(1, 2, 3)" } } as never));

    expect(document.documentElement.style.getPropertyValue("--paseo-terminal-background")).toBe(
      "rgb(1, 2, 3)",
    );
    expect(document.body.style.backgroundColor).toBe("rgb(1, 2, 3)");
    expect(root.style.backgroundColor).toBe("rgb(1, 2, 3)");
    expect(host?.style.backgroundColor).toBe("rgb(1, 2, 3)");

    receive({ type: "setTheme", streamKey: "stream-1", theme: { foreground: "#fff" } });

    expect(document.documentElement.style.getPropertyValue("--paseo-terminal-background")).toBe(
      "#0b0b0b",
    );
    expect(callsOf(runtimeAt(0), "setTheme")).toEqual([{ theme: { foreground: "#fff" } }]);
  });

  it("forwards runtime events to native tagged with the mounted stream", async () => {
    const { receive } = await loadBridge();
    receive(mountMessage("stream-1"));
    const { callbacks } = runtimeAt(0);
    const findResult: TerminalFindResult = {
      resultIndex: 1,
      resultCount: 3,
      limited: false,
      placement: "top",
    };
    const inputMode = { bracketedPaste: true };
    const target = { path: "/repo/a.ts", line: 3 };
    posted = [];

    callbacks.onFindRequest();
    callbacks.onFindResult(findResult);
    callbacks.onInput("ls\r");
    callbacks.onResize({ rows: 24, cols: 80, shouldClaim: true, forceClaim: false });
    callbacks.onTerminalKey({ key: "Enter", ctrl: true, shift: false, alt: false, meta: false });
    callbacks.onPendingModifiersConsumed();
    callbacks.onInputModeChange(inputMode);
    callbacks.onOpenExternalUrl("https://example.com");
    callbacks.onOpenLocalFileLink(target, "side");

    expect(posted).toEqual([
      { type: "findRequest", streamKey: "stream-1" },
      { type: "findResult", streamKey: "stream-1", result: findResult },
      { type: "input", streamKey: "stream-1", data: "ls\r" },
      {
        type: "resize",
        streamKey: "stream-1",
        rows: 24,
        cols: 80,
        shouldClaim: true,
        forceClaim: false,
      },
      {
        type: "terminalKey",
        streamKey: "stream-1",
        key: "Enter",
        ctrl: true,
        shift: false,
        alt: false,
        meta: false,
      },
      { type: "pendingModifiersConsumed", streamKey: "stream-1" },
      { type: "inputModeChange", streamKey: "stream-1", state: inputMode },
      { type: "openExternalUrl", streamKey: "stream-1", url: "https://example.com" },
      { type: "openLocalFileLink", streamKey: "stream-1", target, disposition: "side" },
    ]);
  });

  it("routes output, input and view messages for the mounted stream to the runtime", async () => {
    const { receive } = await loadBridge();
    receive(mountMessage("stream-1"));
    const runtime = runtimeAt(0);
    const state = { rows: 1, cols: 1, grid: [], scrollback: [], cursor: { row: 0, col: 0 } };
    runtime.calls = [];

    receive({ type: "writeOutput", streamKey: "stream-1", text: "héllo" });
    receive({ type: "restoreOutput", streamKey: "stream-1", text: "restored" });
    receive({ type: "renderSnapshot", streamKey: "stream-1", state } as Inbound);
    receive({ type: "paste", streamKey: "stream-1", text: "pasted" });
    receive({ type: "clear", streamKey: "stream-1" });
    receive({ type: "focus", streamKey: "stream-1", forceRefocus: true });
    receive({ type: "resize", streamKey: "stream-1", forceClaim: true });
    receive({ type: "resize", streamKey: "stream-1", forceClaim: false, shouldClaim: false });

    expect(runtime.calls).toEqual([
      { method: "write", input: "héllo" },
      { method: "restoreOutput", input: "restored" },
      { method: "renderSnapshot", input: { state } },
      { method: "paste", input: "pasted" },
      { method: "clear", input: undefined },
      { method: "focus", input: { forceRefocus: true } },
      { method: "resize", input: { shouldClaim: true, forceClaim: true } },
      { method: "resize", input: { shouldClaim: false, forceClaim: false } },
    ]);
  });

  it("routes find and configuration messages to the runtime", async () => {
    const { receive } = await loadBridge();
    receive(mountMessage("stream-1"));
    const runtime = runtimeAt(0);
    const pendingModifiers = { ctrl: false, shift: true, alt: true };
    runtime.calls = [];

    receive({ type: "findWidgetSize", streamKey: "stream-1", size: { width: 200, height: 40 } });
    receive({ type: "find", streamKey: "stream-1", query: "needle", direction: "previous" });
    receive({ type: "find", streamKey: "stream-1", query: "needle" });
    receive({ type: "clearFind", streamKey: "stream-1" });
    receive({ type: "setScrollback", streamKey: "stream-1", lines: 123 });
    receive({ type: "setFont", streamKey: "stream-1", fontFamily: "Courier", fontSize: 16 });
    receive({ type: "setPendingModifiers", streamKey: "stream-1", pendingModifiers });

    expect(runtime.calls).toEqual([
      { method: "find.setWidgetSize", input: { width: 200, height: 40 } },
      { method: "find.search", input: { query: "needle", direction: "previous" } },
      { method: "find.search", input: { query: "needle", direction: undefined } },
      { method: "find.clear", input: undefined },
      { method: "setScrollback", input: { lines: 123 } },
      { method: "setFont", input: { fontFamily: "Courier", fontSize: 16 } },
      { method: "setPendingModifiers", input: { pendingModifiers } },
    ]);
  });

  it("drops messages addressed to a stream that is not mounted", async () => {
    const { receive } = await loadBridge();

    receive({ type: "writeOutput", streamKey: "stream-1", text: "before mount" });
    receive(mountMessage("stream-1"));
    const runtime = runtimeAt(0);
    runtime.calls = [];
    receive({ type: "writeOutput", streamKey: "stream-2", text: "other stream" });
    receive({ type: "find", streamKey: "stream-2", query: "needle" });
    receive({ type: "setScrollback", streamKey: "stream-2", lines: 1 });

    expect(runtime.calls).toEqual([]);
  });

  it("tears the runtime down on unmount and reports the renderer as not ready", async () => {
    const { receive } = await loadBridge();
    receive(mountMessage("stream-1"));
    const runtime = runtimeAt(0);
    posted = [];

    receive({ type: "unmount", streamKey: "stream-1" });

    expect(callsOf(runtime, "unmount")).toHaveLength(1);
    expect(posted).toEqual([{ type: "rendererReady", streamKey: "stream-1", isReady: false }]);

    runtime.calls = [];
    posted = [];
    receive({ type: "writeOutput", streamKey: "stream-1", text: "late" });
    receive({ type: "unmount", streamKey: "stream-1" });

    expect(runtime.calls).toEqual([]);
    expect(posted).toEqual([]);
  });

  it("does not report readiness loss when a stale unmount names another stream", async () => {
    const { receive } = await loadBridge();
    receive(mountMessage("stream-1"));
    posted = [];

    receive({ type: "unmount", streamKey: "stream-0" });

    expect(callsOf(runtimeAt(0), "unmount")).toHaveLength(1);
    expect(posted).toEqual([]);
  });

  it("replaces the mounted stream when another one mounts", async () => {
    const { receive } = await loadBridge();
    receive(mountMessage("stream-1"));
    posted = [];

    receive(mountMessage("stream-2"));

    expect(harness.runtimes).toHaveLength(2);
    expect(callsOf(runtimeAt(0), "unmount")).toHaveLength(1);
    expect(posted).toEqual([
      { type: "rendererReady", streamKey: "stream-1", isReady: false },
      { type: "rendererReady", streamKey: "stream-2", isReady: true },
    ]);

    receive({ type: "paste", streamKey: "stream-1", text: "old" });
    receive({ type: "paste", streamKey: "stream-2", text: "new" });

    expect(callsOf(runtimeAt(0), "paste")).toEqual([]);
    expect(callsOf(runtimeAt(1), "paste")).toEqual(["new"]);
  });

  it("resolves local file links through a native round trip", async () => {
    const { receive } = await loadBridge();
    receive(mountMessage("stream-1"));
    const { callbacks } = runtimeAt(0);
    const first = { text: "src/a.ts:3" };
    const second = { text: "src/b.ts" };
    const target = { path: "/repo/src/b.ts" };
    posted = [];

    const firstResolution = callbacks.onResolveLocalFileLink(first);
    const secondResolution = callbacks.onResolveLocalFileLink(second);

    expect(posted).toEqual([
      { type: "resolveLocalFileLink", streamKey: "stream-1", requestId: 1, source: first },
      { type: "resolveLocalFileLink", streamKey: "stream-1", requestId: 2, source: second },
    ]);

    receive({
      type: "resolveLocalFileLinkResponse",
      streamKey: "stream-1",
      requestId: 2,
      target,
    } as Inbound);
    // An answer for a request that is not pending must not disturb the outstanding one.
    receive({
      type: "resolveLocalFileLinkResponse",
      streamKey: "stream-1",
      requestId: 99,
      target,
    } as Inbound);
    await expect(secondResolution).resolves.toEqual(target);

    receive({
      type: "resolveLocalFileLinkResponse",
      streamKey: "stream-1",
      requestId: 1,
      target: null,
    });
    await expect(firstResolution).resolves.toBeNull();
  });

  it("answers outstanding local file link requests with no target when the stream unmounts", async () => {
    const { receive } = await loadBridge();
    receive(mountMessage("stream-1"));
    const { callbacks } = runtimeAt(0);

    const pending = callbacks.onResolveLocalFileLink({ text: "src/a.ts" });
    receive({ type: "unmount", streamKey: "stream-1" });

    await expect(pending).resolves.toBeNull();

    posted = [];
    await expect(callbacks.onResolveLocalFileLink({ text: "src/a.ts" })).resolves.toBeNull();
    expect(posted).toEqual([]);
  });

  it("reports a failing message to native instead of throwing into the webview", async () => {
    const { receive } = await loadBridge();
    harness.mountError = new Error("xterm exploded");

    expect(() => receive(mountMessage("stream-1"))).not.toThrow();

    const [debug] = messagesOfType("debug");
    expect(debug).toMatchObject({
      type: "debug",
      message: "terminal webview receive failed",
      details: { message: "xterm exploded" },
    });
    expect(messagesOfType("rendererReady")).toEqual([]);
  });

  it("reports non-Error failures as they were thrown", async () => {
    const { receive } = await loadBridge();
    harness.mountError = "plain failure" as unknown as Error;

    receive(mountMessage("stream-1"));

    expect(messagesOfType("debug")).toEqual([
      { type: "debug", message: "terminal webview receive failed", details: "plain failure" },
    ]);
  });

  it("blurs the mounted terminal on request and tolerates a blur with nothing mounted", async () => {
    await loadBridge();
    const blur = window.__PASEO_TERMINAL_WEBVIEW_BLUR__;

    expect(() => blur?.()).not.toThrow();
    window.__PASEO_TERMINAL_WEBVIEW_RECEIVE__?.(mountMessage("stream-1"));
    blur?.();

    expect(callsOf(runtimeAt(0), "blur")).toHaveLength(1);
  });

  describe("swipe gestures", () => {
    async function mountWithSwipes(enabled: boolean) {
      const bridge = await loadBridge();
      bridge.receive(mountMessage("stream-1", { swipeGesturesEnabled: enabled } as never));
      posted = [];
      return bridge;
    }

    it("reports one horizontal swipe per drag, in the direction of travel", async () => {
      const { root } = await mountWithSwipes(true);

      pointer(root, "pointerdown", { x: 100, y: 100 });
      pointer(root, "pointermove", { x: 110, y: 100 });
      expect(posted).toEqual([]);
      const firing = pointer(root, "pointermove", { x: 130, y: 104 });
      pointer(root, "pointermove", { x: 180, y: 104 });

      expect(posted).toEqual([{ type: "swipeRight", streamKey: "stream-1" }]);
      expect(firing.defaultPrevented).toBe(true);

      pointer(root, "pointerup", { x: 180, y: 104 });
      pointer(root, "pointerdown", { x: 200, y: 100 });
      pointer(root, "pointermove", { x: 160, y: 100 });

      expect(posted).toEqual([
        { type: "swipeRight", streamKey: "stream-1" },
        { type: "swipeLeft", streamKey: "stream-1" },
      ]);
    });

    it("gives a vertical drag back to scrolling and ignores the rest of it", async () => {
      const { root } = await mountWithSwipes(true);

      pointer(root, "pointerdown", { x: 100, y: 100 });
      pointer(root, "pointermove", { x: 104, y: 120 });
      pointer(root, "pointermove", { x: 160, y: 120 });

      expect(posted).toEqual([]);
    });

    it("ignores drags that are too diagonal to be a swipe", async () => {
      const { root } = await mountWithSwipes(true);

      pointer(root, "pointerdown", { x: 100, y: 100 });
      pointer(root, "pointermove", { x: 124, y: 76 });

      expect(posted).toEqual([]);
    });

    it("tracks only the pointer that started the drag", async () => {
      const { root } = await mountWithSwipes(true);

      pointer(root, "pointerdown", { x: 100, y: 100, pointerId: 7 });
      pointer(root, "pointermove", { x: 160, y: 100, pointerId: 8 });
      pointer(root, "pointerup", { x: 160, y: 100, pointerId: 8 });
      expect(posted).toEqual([]);

      pointer(root, "pointermove", { x: 160, y: 100, pointerId: 7 });
      expect(posted).toEqual([{ type: "swipeRight", streamKey: "stream-1" }]);
    });

    it("ignores secondary pointers and stops tracking when the pointer is cancelled", async () => {
      const { root } = await mountWithSwipes(true);

      pointer(root, "pointerdown", { x: 100, y: 100, isPrimary: false });
      pointer(root, "pointermove", { x: 160, y: 100 });
      expect(posted).toEqual([]);

      pointer(root, "pointerdown", { x: 100, y: 100 });
      pointer(root, "pointercancel", { x: 100, y: 100 });
      pointer(root, "pointermove", { x: 160, y: 100 });
      expect(posted).toEqual([]);
    });

    it("reports nothing while swipe gestures are disabled, until native enables them", async () => {
      const { root, receive } = await mountWithSwipes(false);

      pointer(root, "pointerdown", { x: 100, y: 100 });
      pointer(root, "pointermove", { x: 160, y: 100 });
      expect(posted).toEqual([]);

      receive({ type: "setSwipeGesturesEnabled", streamKey: "stream-1", enabled: true });
      pointer(root, "pointerdown", { x: 100, y: 100 });
      pointer(root, "pointermove", { x: 160, y: 100 });
      expect(posted).toEqual([{ type: "swipeRight", streamKey: "stream-1" }]);
    });

    it("reports nothing once the stream is unmounted mid-drag", async () => {
      const { root, receive } = await mountWithSwipes(true);

      pointer(root, "pointerdown", { x: 100, y: 100 });
      receive({ type: "unmount", streamKey: "stream-1" });
      posted = [];
      pointer(root, "pointermove", { x: 160, y: 100 });

      expect(posted).toEqual([]);
    });
  });

  describe("tap to focus", () => {
    const finger: TouchPoint = { identifier: 3, clientX: 50, clientY: 60 };

    async function mounted() {
      const bridge = await loadBridge();
      bridge.receive(mountMessage("stream-1"));
      const runtime = runtimeAt(0);
      runtime.calls = [];
      return { ...bridge, runtime };
    }

    it("refocuses the terminal when a single finger taps without moving", async () => {
      const { root, runtime } = await mounted();

      touch(root, "touchstart", { touches: [finger] });
      touch(root, "touchmove", { touches: [{ ...finger, clientX: 54, clientY: 63 }] });
      touch(root, "touchend", { changedTouches: [finger] });

      expect(runtime.calls).toEqual([{ method: "focus", input: { forceRefocus: true } }]);
    });

    it("treats a finger that travelled as a scroll, not a tap", async () => {
      const { root, runtime } = await mounted();

      touch(root, "touchstart", { touches: [finger] });
      touch(root, "touchmove", { touches: [{ ...finger, clientY: 90 }] });
      touch(root, "touchend", { changedTouches: [finger] });

      expect(runtime.calls).toEqual([]);
    });

    it("does not focus for multi-finger, cancelled or unrelated touches", async () => {
      const { root, runtime } = await mounted();
      const other: TouchPoint = { identifier: 9, clientX: 10, clientY: 10 };

      touch(root, "touchstart", { touches: [finger, other] });
      touch(root, "touchend", { changedTouches: [finger] });

      touch(root, "touchstart", { touches: [finger] });
      touch(root, "touchcancel", {});
      touch(root, "touchend", { changedTouches: [finger] });

      touch(root, "touchstart", { touches: [finger] });
      touch(root, "touchmove", { touches: [other] });
      touch(root, "touchend", { changedTouches: [other] });

      expect(runtime.calls).toEqual([]);
    });
  });
});
