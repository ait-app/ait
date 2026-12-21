/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ILink, ILinkProvider, Terminal as XtermTerminal } from "@xterm/xterm";
import type { TerminalState } from "@ait/protocol/messages";
import type { TerminalInputModeState } from "@ait/protocol/terminal-input-mode";
import type { TerminalFindResult } from "./terminal-emulator-runtime";

interface FakeWebglAddon {
  disposed: boolean;
  loseContext: () => void;
}

const env = vi.hoisted(() => {
  // xterm measures glyphs and parses colours through a 2D canvas, which jsdom does not provide.
  // The shim must exist before xterm is imported, so it is installed here rather than in a hook.
  HTMLCanvasElement.prototype.getContext = function getContext() {
    return {
      font: "",
      fillStyle: "",
      globalCompositeOperation: "",
      measureText: (text: string) => ({ width: text.length * 8 }),
      fillRect() {},
      clearRect() {},
      createLinearGradient: () => ({ addColorStop() {} }),
      getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 255]) }),
    };
  } as unknown as HTMLCanvasElement["getContext"];

  return {
    fit: { cols: 80, rows: 24, error: null as Error | null, calls: 0 },
    webgl: { instances: [] as FakeWebglAddon[], failConstruction: false },
    image: { created: 0, disposed: 0 },
  };
});

// jsdom has no layout, so the real fit addon can never propose a size: this one applies the size
// the test says the container now fits.
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class FitAddon {
    private terminal: XtermTerminal | null = null;
    activate(terminal: XtermTerminal): void {
      this.terminal = terminal;
    }
    fit(): void {
      env.fit.calls += 1;
      if (env.fit.error) throw env.fit.error;
      this.terminal?.resize(env.fit.cols, env.fit.rows);
    }
    dispose(): void {}
  },
}));
// No WebGL in jsdom: stand-ins record the renderer lifecycle the runtime drives.
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class WebglAddon implements FakeWebglAddon {
    disposed = false;
    loseContext: () => void = () => {};
    constructor() {
      if (env.webgl.failConstruction) throw new Error("WebGL2 not supported");
      env.webgl.instances.push(this);
    }
    activate(): void {}
    onContextLoss(handler: () => void): void {
      this.loseContext = handler;
    }
    dispose(): void {
      this.disposed = true;
    }
  },
}));
vi.mock("@xterm/addon-image", () => ({
  ImageAddon: class ImageAddon {
    constructor() {
      env.image.created += 1;
    }
    activate(): void {}
    dispose(): void {
      env.image.disposed += 1;
    }
  },
}));

import { Terminal } from "@xterm/xterm";
import { encodeTerminalOutput, TerminalEmulatorRuntime } from "./terminal-emulator-runtime";

type RuntimeCallbacks = Parameters<TerminalEmulatorRuntime["setCallbacks"]>[0]["callbacks"];
type ResizeEvent = Parameters<NonNullable<RuntimeCallbacks["onResize"]>>[0];
type TerminalKey = Parameters<NonNullable<RuntimeCallbacks["onTerminalKey"]>>[0];

const THEME = { background: "rgb(1, 2, 3)", foreground: "#c8c8c8" };
const STARTUP_MS = 2_100;
const WRITE_MS = 20;

let observers: Array<{ callback: () => void; targets: Element[]; disconnected: boolean }> = [];
let mountedRuntimes: TerminalEmulatorRuntime[] = [];
let rootSize = { width: 800, height: 480 };

interface Mounted {
  runtime: TerminalEmulatorRuntime;
  root: HTMLDivElement;
  host: HTMLDivElement;
  container: HTMLDivElement;
  inputs: string[];
  resizes: ResizeEvent[];
  findResults: TerminalFindResult[];
  inputModes: TerminalInputModeState[];
  keys: TerminalKey[];
  externalUrls: string[];
  callbacks: RuntimeCallbacks;
  terminal: () => XtermTerminal;
}

function createSurface(): {
  root: HTMLDivElement;
  host: HTMLDivElement;
  container: HTMLDivElement;
} {
  const container = document.createElement("div");
  const root = document.createElement("div");
  const host = document.createElement("div");
  root.appendChild(host);
  container.appendChild(root);
  document.body.appendChild(container);
  Object.defineProperty(root, "offsetWidth", { get: () => rootSize.width });
  Object.defineProperty(root, "offsetHeight", { get: () => rootSize.height });
  return { root, host, container };
}

function mountRuntime(
  options: {
    isMac?: boolean;
    initialSnapshot?: TerminalState | null;
    settle?: boolean;
    callbacks?: RuntimeCallbacks;
    scrollback?: number;
  } = {},
): Mounted {
  const surface = createSurface();
  const runtime = new TerminalEmulatorRuntime({ isMac: options.isMac ?? false });
  mountedRuntimes.push(runtime);
  const inputs: string[] = [];
  const resizes: ResizeEvent[] = [];
  const findResults: TerminalFindResult[] = [];
  const inputModes: TerminalInputModeState[] = [];
  const keys: TerminalKey[] = [];
  const externalUrls: string[] = [];
  const callbacks: RuntimeCallbacks = {
    onInput: (data) => void inputs.push(data),
    onResize: (event) => void resizes.push(event),
    onFindResult: (result) => void findResults.push(result),
    onInputModeChange: (state) => void inputModes.push(state),
    onTerminalKey: (key) => void keys.push(key),
    onOpenExternalUrl: (url) => void externalUrls.push(url),
    ...options.callbacks,
  };
  runtime.setCallbacks({ callbacks });
  runtime.mount({
    ...surface,
    initialSnapshot: options.initialSnapshot ?? null,
    scrollback: options.scrollback ?? 500,
    theme: THEME,
    fontFamily: "Menlo",
    fontSize: 15,
  });
  if (options.settle !== false) {
    vi.advanceTimersByTime(STARTUP_MS);
    resizes.length = 0;
  }
  return {
    runtime,
    ...surface,
    inputs,
    resizes,
    findResults,
    inputModes,
    keys,
    externalUrls,
    callbacks,
    terminal: () => {
      const terminal = window.__paseoTerminal;
      if (!terminal) throw new Error("no terminal is mounted");
      return terminal;
    },
  };
}

/** Writes output and lets xterm parse it; fails if the runtime never reports the commit. */
function write(runtime: TerminalEmulatorRuntime, text: string): void {
  let committed = false;
  runtime.write({
    data: encodeTerminalOutput(text),
    onCommitted: () => {
      committed = true;
    },
  });
  vi.advanceTimersByTime(WRITE_MS);
  expect(committed).toBe(true);
}

function lineText(terminal: XtermTerminal, index: number): string {
  return terminal.buffer.active.getLine(index)?.translateToString(true) ?? "";
}

function lines(
  count: number,
  text: (index: number) => string = (index) => `line ${index}`,
): string {
  return Array.from({ length: count }, (_, index) => text(index)).join("\r\n");
}

interface TouchPoint {
  identifier: number;
  clientX: number;
  clientY: number;
}

function touch(
  target: Element,
  type: string,
  input: { touches?: TouchPoint[]; changedTouches?: TouchPoint[] } = {},
): Event {
  // xterm reads TouchList.item() and page coordinates alongside our client coordinates.
  function touchList(points: TouchPoint[] = []) {
    const list = points.map((point) => ({
      ...point,
      target,
      pageX: point.clientX,
      pageY: point.clientY,
    }));
    return Object.assign(list, { item: (index: number) => list[index] ?? null });
  }
  const touches = touchList(input.touches);
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    touches,
    targetTouches: touches,
    changedTouches: touchList(input.changedTouches ?? input.touches),
  });
  target.dispatchEvent(event);
  return event;
}

function keydown(terminal: XtermTerminal, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  terminal.textarea?.dispatchEvent(event);
  return event;
}

function snapshotOf(rows: string[], cols: number): TerminalState {
  return {
    rows: rows.length,
    cols,
    grid: rows.map((row) => Array.from({ length: cols }, (_, col) => ({ char: row[col] ?? " " }))),
    scrollback: [],
    cursor: { row: 0, col: 0 },
  } as TerminalState;
}

describe("TerminalEmulatorRuntime mounted on a terminal surface", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    observers = [];
    mountedRuntimes = [];
    rootSize = { width: 800, height: 480 };
    env.fit.cols = 80;
    env.fit.rows = 24;
    env.fit.error = null;
    env.fit.calls = 0;
    env.webgl.instances = [];
    env.webgl.failConstruction = false;
    env.image.created = 0;
    env.image.disposed = 0;
    vi.stubGlobal(
      "ResizeObserver",
      class ResizeObserver {
        private readonly record: (typeof observers)[number];
        constructor(callback: () => void) {
          this.record = { callback, targets: [], disconnected: false };
          observers.push(this.record);
        }
        observe(target: Element): void {
          this.record.targets.push(target);
        }
        disconnect(): void {
          this.record.disconnected = true;
        }
      },
    );
  });

  afterEach(() => {
    for (const runtime of mountedRuntimes) runtime.unmount();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    document.body.removeAttribute("style");
    document.documentElement.removeAttribute("style");
    Reflect.deleteProperty(document, "fonts");
    Reflect.deleteProperty(window, "visualViewport");
  });

  describe("mounting", () => {
    it("opens a terminal in the host with the requested options and theme background", () => {
      const surface = createSurface();
      surface.host.innerHTML = "<p>stale renderer</p>";
      const runtime = new TerminalEmulatorRuntime({ isMac: false });
      mountedRuntimes.push(runtime);

      runtime.mount({
        ...surface,
        initialSnapshot: null,
        scrollback: 1_234,
        theme: THEME,
        fontFamily: "  Menlo ",
        fontSize: 15,
      });

      const terminal = window.__paseoTerminal;
      expect(terminal).toBeInstanceOf(Terminal);
      expect(surface.host.querySelector("p")).toBeNull();
      expect(surface.host.querySelector(".xterm")).toBe(terminal?.element);
      expect(terminal?.options.scrollback).toBe(1_234);
      expect(terminal?.options.fontFamily).toBe("Menlo");
      expect(terminal?.options.fontSize).toBe(15);
      expect(terminal?.options.theme).toEqual({ ...THEME, overviewRulerBorder: "rgb(1, 2, 3)" });
      expect(terminal?.unicode.activeVersion).toBe("11");
      expect(surface.root.style.backgroundColor).toBe("rgb(1, 2, 3)");
      expect(surface.host.style.backgroundColor).toBe("rgb(1, 2, 3)");
      expect(terminal?.element?.style.backgroundColor).toBe("rgb(1, 2, 3)");
    });

    it("uses the default font and a dark background when the caller specifies neither", () => {
      const surface = createSurface();
      const runtime = new TerminalEmulatorRuntime({ isMac: false });
      mountedRuntimes.push(runtime);

      runtime.mount({ ...surface, initialSnapshot: null, scrollback: 10, theme: {} });

      const terminal = window.__paseoTerminal;
      expect(terminal?.options.fontSize).toBe(13);
      expect(terminal?.options.fontFamily).toContain("monospace");
      expect(terminal?.options.theme?.overviewRulerBorder).toBe("transparent");
      expect(surface.root.style.backgroundColor).toBe("rgb(11, 11, 11)");
    });

    it("reports the fitted size without claiming it when it mounts", () => {
      env.fit.cols = 100;
      env.fit.rows = 30;

      const { resizes } = mountRuntime({ settle: false });

      expect(resizes[0]).toEqual({ rows: 30, cols: 100, shouldClaim: false, forceClaim: false });
      expect(resizes.every((event) => event.shouldClaim === false)).toBe(true);
    });

    it("keeps refitting while the layout settles after mount", () => {
      const { resizes } = mountRuntime({ settle: false });
      const afterMount = resizes.length;

      env.fit.cols = 120;
      vi.advanceTimersByTime(STARTUP_MS);

      expect(resizes.length).toBeGreaterThan(afterMount);
      expect(resizes.at(-1)).toEqual({
        rows: 24,
        cols: 120,
        shouldClaim: false,
        forceClaim: false,
      });

      // Once the settle window has passed nothing refits on its own.
      const settled = resizes.length;
      vi.advanceTimersByTime(10_000);
      expect(resizes).toHaveLength(settled);
    });

    it("renders the initial snapshot before any live output", () => {
      env.fit.cols = 20;
      env.fit.rows = 2;
      const { runtime, terminal, inputModes } = mountRuntime({
        initialSnapshot: snapshotOf(["restored one", "restored two"], 20),
      });

      expect(terminal().cols).toBe(20);
      expect(terminal().rows).toBe(2);
      expect(lineText(terminal(), 0)).toBe("restored one");
      expect(lineText(terminal(), 1)).toBe("restored two");
      expect(inputModes).toEqual([]);

      write(runtime, "\x1b[2;1Hlive output ");
      expect(lineText(terminal(), 1)).toBe("live output ");
    });

    it("locks the page to the viewport while mounted and restores it on unmount", () => {
      document.documentElement.style.overflow = "scroll";
      document.body.style.margin = "4px";
      document.body.style.height = "50%";

      const { runtime, container } = mountRuntime();

      expect(document.documentElement.style.overflow).toBe("hidden");
      expect(document.documentElement.style.height).toBe("100%");
      expect(document.body.style.overflow).toBe("hidden");
      expect(document.body.style.margin).toBe("0px");
      expect(document.body.style.height).toBe("100%");
      expect(container.style.overflow).toBe("hidden");
      expect(container.style.width).toBe("100%");

      runtime.unmount();

      expect(document.documentElement.style.overflow).toBe("scroll");
      expect(document.documentElement.style.height).toBe("");
      expect(document.body.style.overflow).toBe("");
      expect(document.body.style.margin).toBe("4px");
      expect(document.body.style.height).toBe("50%");
      expect(container.style.overflow).toBe("");
      expect(container.style.width).toBe("");
    });

    it("replaces the previous terminal when mounted again", () => {
      const first = mountRuntime();
      const firstTerminal = first.terminal();
      write(first.runtime, "old session");

      first.runtime.mount({
        root: first.root,
        host: first.host,
        initialSnapshot: null,
        scrollback: 50,
        theme: THEME,
      });

      const second = first.terminal();
      expect(second).not.toBe(firstTerminal);
      expect(first.host.querySelectorAll(".xterm")).toHaveLength(1);
      expect(lineText(second, 0)).toBe("");
    });
  });

  describe("unmounting", () => {
    it("disposes the terminal and stops reacting to the page", () => {
      const { runtime, host, resizes, inputs, terminal } = mountRuntime();
      const mountedTerminal = terminal();

      runtime.unmount();
      resizes.length = 0;

      expect(window.__paseoTerminal).toBeUndefined();
      expect(host.querySelector(".xterm")).toBeNull();
      expect(observers.every((observer) => observer.disconnected)).toBe(true);

      env.fit.cols = 132;
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      runtime.resize({ forceRefresh: true });
      vi.advanceTimersByTime(STARTUP_MS);
      expect(resizes).toEqual([]);

      // Calls that arrive after teardown are ignored rather than reaching a disposed terminal.
      expect(() => {
        runtime.focus();
        runtime.blur();
        runtime.paste("late");
        runtime.setTheme({ theme: THEME });
      }).not.toThrow();
      expect(inputs).toEqual([]);
      expect(mountedTerminal.element?.isConnected ?? false).toBe(false);
    });

    it("never starts the WebGL renderer when unmounted before the first frame", () => {
      const { runtime } = mountRuntime({ settle: false });

      runtime.unmount();
      vi.advanceTimersByTime(STARTUP_MS);

      expect(env.webgl.instances).toEqual([]);
      expect(env.image.created).toBe(0);
    });

    it("does not clear a terminal global owned by a newer runtime", () => {
      const first = mountRuntime();
      const second = mountRuntime();
      const current = second.terminal();

      first.runtime.unmount();

      expect(window.__paseoTerminal).toBe(current);
    });
  });

  describe("input", () => {
    it("forwards typed and pasted data", () => {
      const { runtime, terminal, inputs } = mountRuntime();

      terminal().input("ls -la\r", true);
      runtime.paste("pasted text");

      expect(inputs).toEqual(["ls -la\r", "pasted text"]);
    });

    it("wraps pasted text when the program enabled bracketed paste", () => {
      const { runtime, inputs, inputModes } = mountRuntime();

      write(runtime, "\x1b[?2004h");
      runtime.paste("pasted");

      expect(inputs).toEqual(["\x1b[200~pasted\x1b[201~"]);
      expect(inputModes.at(-1)).toMatchObject({ bracketedPaste: true });
    });

    it("moves keyboard focus into and out of the terminal", () => {
      const { runtime, terminal } = mountRuntime();
      const textarea = terminal().textarea;
      const blurSpy = vi.spyOn(terminal(), "blur");

      runtime.focus();
      expect(document.activeElement).toBe(textarea);
      expect(blurSpy).not.toHaveBeenCalled();

      // A forced refocus drops focus first so the software keyboard reopens.
      runtime.focus({ forceRefocus: true });
      expect(blurSpy).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(textarea);

      runtime.blur();
      expect(document.activeElement).not.toBe(textarea);
    });

    it("sends macOS line-editing shortcuts as the control codes shells expect", () => {
      const { terminal, inputs } = mountRuntime({ isMac: true });
      const scrollToBottom = vi.spyOn(terminal(), "scrollToBottom");

      const event = keydown(terminal(), { key: "Backspace", metaKey: true });
      keydown(terminal(), { key: "ArrowLeft", altKey: true });

      expect(inputs).toEqual(["\x15", "\x1bb"]);
      expect(event.defaultPrevented).toBe(true);
      // Editing jumps back to the prompt, as typing does.
      expect(scrollToBottom).toHaveBeenCalledTimes(2);
    });

    it("leaves the same keys to xterm on other platforms", () => {
      const { terminal, inputs } = mountRuntime({ isMac: false });

      keydown(terminal(), { key: "Backspace", metaKey: true });

      expect(inputs).not.toContain("\x15");
    });

    it("combines a pending on-screen modifier with the next key and consumes it", () => {
      const consumed = vi.fn();
      const { runtime, terminal, keys, inputs } = mountRuntime({
        callbacks: { onPendingModifiersConsumed: consumed },
      });

      runtime.setPendingModifiers({ pendingModifiers: { ctrl: true, shift: false, alt: false } });
      const event = keydown(terminal(), { key: "c" });

      expect(keys).toEqual([{ key: "c", ctrl: true, shift: false, alt: false, meta: false }]);
      expect(consumed).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
      expect(inputs).toEqual([]);
    });
  });

  describe("terminal queries in program output", () => {
    it("does not answer device and status queries the daemon already answers", () => {
      const { runtime, inputs, terminal } = mountRuntime();

      write(
        runtime,
        "\x1b[c\x1b[>c\x1b[=c\x1b[5n\x1b[6n\x1b[?6n\x1b[1;1R\x1b[4$p\x1b[?2004$pvisible",
      );

      expect(inputs).toEqual([]);
      expect(lineText(terminal(), 0)).toBe("visible");
    });

    it("answers colour queries from the displayed theme", () => {
      const { runtime, inputs } = mountRuntime();

      write(runtime, "\x1b]10;?\x07");

      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toContain("]10;rgb:c8c8/c8c8/c8c8");
    });

    it("stays silent while replaying restored output, then answers live queries again", () => {
      const { runtime, inputs, terminal } = mountRuntime();
      let committed = false;

      runtime.restoreOutput({
        data: encodeTerminalOutput("\x1b]10;?\x07history"),
        onCommitted: () => {
          committed = true;
        },
      });
      vi.advanceTimersByTime(WRITE_MS);

      expect(committed).toBe(true);
      expect(lineText(terminal(), 0)).toBe("history");
      expect(inputs).toEqual([]);

      write(runtime, "\x1b]10;?\x07");
      expect(inputs).toHaveLength(1);
    });
  });

  describe("links", () => {
    it("opens hyperlinks through the host instead of the browser", () => {
      const open = vi.spyOn(window, "open").mockImplementation(() => null);
      const { terminal, externalUrls } = mountRuntime();
      const click = new MouseEvent("click", { cancelable: true });

      terminal().options.linkHandler?.activate(click, "https://example.com/docs", {
        start: { x: 1, y: 1 },
        end: { x: 5, y: 1 },
      });

      expect(externalUrls).toEqual(["https://example.com/docs"]);
      expect(click.defaultPrevented).toBe(true);
      expect(open).not.toHaveBeenCalled();
    });

    it("resolves file paths in output through the host and opens the resolved target", async () => {
      vi.useRealTimers();
      const registerLinkProvider = vi.spyOn(Terminal.prototype, "registerLinkProvider");
      const resolved: unknown[] = [];
      const opened: Array<{ target: unknown; disposition: string }> = [];
      const surface = createSurface();
      const runtime = new TerminalEmulatorRuntime({ isMac: false });
      mountedRuntimes.push(runtime);
      runtime.setCallbacks({
        callbacks: {
          onResolveLocalFileLink: (source) => {
            resolved.push(source);
            return source.path === "src/app.ts"
              ? { path: "/repo/src/app.ts", lineStart: 12 }
              : null;
          },
          onOpenLocalFileLink: (target, disposition) => void opened.push({ target, disposition }),
        },
      });
      runtime.mount({ ...surface, initialSnapshot: null, scrollback: 10, theme: THEME });
      const provider = registerLinkProvider.mock.calls
        .map(([candidate]) => candidate as ILinkProvider)
        .at(-1);
      if (!provider) throw new Error("the runtime registered no link provider");

      await new Promise<void>((resolve) => {
        runtime.write({
          data: encodeTerminalOutput("error in src/app.ts:12 and src/missing.ts"),
          onCommitted: resolve,
        });
      });
      const links = await new Promise<ILink[] | undefined>((resolve) => {
        void provider.provideLinks(1, resolve);
      });

      expect(resolved).toEqual([
        { text: "src/app.ts:12", path: "src/app.ts", lineStart: 12 },
        { text: "src/missing.ts", path: "src/missing.ts" },
      ]);
      expect(links?.map((link) => link.text)).toEqual(["src/app.ts:12"]);

      links?.[0]?.activate(new MouseEvent("click", { cancelable: true }), "src/app.ts:12");
      links?.[0]?.activate(
        new MouseEvent("click", { cancelable: true, ctrlKey: true }),
        "src/app.ts:12",
      );

      expect(opened).toEqual([
        { target: { path: "/repo/src/app.ts", lineStart: 12 }, disposition: "main" },
        { target: { path: "/repo/src/app.ts", lineStart: 12 }, disposition: "side" },
      ]);
    });

    it("offers no file links when the host does not resolve them", async () => {
      vi.useRealTimers();
      const registerLinkProvider = vi.spyOn(Terminal.prototype, "registerLinkProvider");
      const surface = createSurface();
      const runtime = new TerminalEmulatorRuntime({ isMac: false });
      mountedRuntimes.push(runtime);
      runtime.mount({ ...surface, initialSnapshot: null, scrollback: 10, theme: THEME });
      const provider = registerLinkProvider.mock.calls
        .map(([candidate]) => candidate as ILinkProvider)
        .at(-1);

      await new Promise<void>((resolve) => {
        runtime.write({ data: encodeTerminalOutput("see src/app.ts:12"), onCommitted: resolve });
      });
      const links = await new Promise<ILink[] | undefined>((resolve) => {
        void provider?.provideLinks(1, resolve);
      });

      expect(links).toBeUndefined();
    });
  });

  describe("resizing", () => {
    it("reports a new size once when the window resizes", () => {
      const { resizes } = mountRuntime();

      env.fit.cols = 100;
      env.fit.rows = 30;
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("resize"));

      expect(resizes).toEqual([{ rows: 30, cols: 100, shouldClaim: false, forceClaim: false }]);
    });

    it("refits when the terminal surface itself changes size", () => {
      const { resizes, root, host } = mountRuntime();
      const observer = observers.at(-1);

      expect(observer?.targets).toEqual([root, host]);
      env.fit.rows = 12;
      observer?.callback();

      expect(resizes).toEqual([{ rows: 12, cols: 80, shouldClaim: false, forceClaim: false }]);
    });

    it("claims the size when the user asks for it, even if it did not change", () => {
      const { runtime, resizes } = mountRuntime();

      runtime.resize();
      expect(resizes).toEqual([]);

      runtime.resize({ forceClaim: true });
      expect(resizes).toEqual([{ rows: 24, cols: 80, shouldClaim: true, forceClaim: true }]);

      env.fit.cols = 90;
      runtime.resize();
      expect(resizes.at(-1)).toEqual({ rows: 24, cols: 90, shouldClaim: true, forceClaim: false });
    });

    it("re-announces the size when the page regains focus or visibility", () => {
      const { resizes } = mountRuntime();

      window.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(WRITE_MS);

      // Once immediately and once on the next frame, without claiming the terminal.
      expect(resizes).toEqual([
        { rows: 24, cols: 80, shouldClaim: false, forceClaim: false },
        { rows: 24, cols: 80, shouldClaim: false, forceClaim: false },
      ]);

      resizes.length = 0;
      document.dispatchEvent(new Event("visibilitychange"));
      expect(resizes).toHaveLength(1);
    });

    it("does not measure while the surface is collapsed", () => {
      const { runtime, resizes } = mountRuntime();
      const fitsBefore = env.fit.calls;

      rootSize = { width: 0, height: 480 };
      env.fit.cols = 40;
      runtime.resize({ forceRefresh: true });
      rootSize = { width: 800, height: 0 };
      runtime.resize({ forceRefresh: true });

      expect(env.fit.calls).toBe(fitsBefore);
      expect(resizes).toEqual([]);

      rootSize = { width: 400, height: 480 };
      runtime.resize({ shouldClaim: false });
      expect(resizes).toEqual([{ rows: 24, cols: 40, shouldClaim: false, forceClaim: false }]);
    });

    it("reports nothing when measuring fails", () => {
      const { runtime, resizes } = mountRuntime();

      env.fit.error = new Error("renderer not ready");
      runtime.resize({ forceRefresh: true });

      expect(resizes).toEqual([]);
    });

    it("refits when the on-screen keyboard changes the visual viewport", () => {
      const visualViewport = new EventTarget();
      Object.defineProperty(window, "visualViewport", {
        configurable: true,
        value: visualViewport,
      });
      const { runtime, resizes } = mountRuntime();

      env.fit.rows = 10;
      visualViewport.dispatchEvent(new Event("resize"));
      expect(resizes).toEqual([{ rows: 10, cols: 80, shouldClaim: false, forceClaim: false }]);

      runtime.unmount();
      resizes.length = 0;
      env.fit.rows = 24;
      visualViewport.dispatchEvent(new Event("resize"));
      expect(resizes).toEqual([]);
    });

    it("refits once web fonts finish loading, because glyph metrics change", async () => {
      const fonts = Object.assign(new EventTarget(), { ready: Promise.resolve() });
      Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
      const { runtime, resizes } = mountRuntime();

      await fonts.ready;
      await Promise.resolve();
      expect(resizes).toEqual([{ rows: 24, cols: 80, shouldClaim: false, forceClaim: false }]);

      fonts.dispatchEvent(new Event("loadingdone"));
      expect(resizes).toHaveLength(2);

      runtime.unmount();
      resizes.length = 0;
      fonts.dispatchEvent(new Event("loadingdone"));
      expect(resizes).toEqual([]);
    });

    it("applies font changes to the live terminal and re-announces the size", () => {
      const { runtime, terminal, resizes } = mountRuntime();

      runtime.setFont({ fontFamily: "Courier", fontSize: 20 });

      expect(terminal().options.fontFamily).toBe("Courier");
      expect(terminal().options.fontSize).toBe(20);
      expect(resizes).toEqual([{ rows: 24, cols: 80, shouldClaim: false, forceClaim: false }]);
    });
  });

  describe("theme", () => {
    it("repaints the terminal surface when the theme changes", () => {
      const { runtime, root, host, terminal } = mountRuntime();

      runtime.setTheme({ theme: { background: "rgb(9, 9, 9)" } });

      expect(terminal().options.theme).toEqual({
        background: "rgb(9, 9, 9)",
        overviewRulerBorder: "rgb(9, 9, 9)",
      });
      expect(root.style.backgroundColor).toBe("rgb(9, 9, 9)");
      expect(host.style.backgroundColor).toBe("rgb(9, 9, 9)");
      expect(terminal().element?.style.backgroundColor).toBe("rgb(9, 9, 9)");
    });
  });

  describe("accelerated renderer", () => {
    it("starts the WebGL renderer and inline images on the first frame", () => {
      const { resizes } = mountRuntime({ settle: false });
      expect(env.webgl.instances).toEqual([]);
      resizes.length = 0;

      vi.advanceTimersByTime(STARTUP_MS);

      expect(env.webgl.instances).toHaveLength(1);
      expect(env.image.created).toBe(1);
      // Cell metrics differ between renderers, so the size is announced again.
      expect(resizes.length).toBeGreaterThan(0);
    });

    it("still ignores device queries after the image addon registers its own handlers", () => {
      const { runtime, inputs } = mountRuntime();
      expect(env.image.created).toBe(1);

      write(runtime, "\x1b[c\x1b[6n");

      expect(inputs).toEqual([]);
    });

    it("falls back to the DOM renderer when the GPU context is lost", () => {
      const { runtime, resizes, terminal } = mountRuntime();
      const [webgl] = env.webgl.instances;

      webgl.loseContext();

      expect(webgl.disposed).toBe(true);
      expect(env.image.disposed).toBe(1);
      expect(resizes).toEqual([{ rows: 24, cols: 80, shouldClaim: false, forceClaim: false }]);

      write(runtime, "still rendering");
      expect(lineText(terminal(), 0)).toBe("still rendering");
    });

    it("keeps working without WebGL", () => {
      env.webgl.failConstruction = true;

      const { runtime, terminal } = mountRuntime();

      expect(env.webgl.instances).toEqual([]);
      expect(env.image.created).toBe(0);
      write(runtime, "dom renderer");
      expect(lineText(terminal(), 0)).toBe("dom renderer");
    });

    it("releases the WebGL renderer on unmount", () => {
      const { runtime } = mountRuntime();
      const [webgl] = env.webgl.instances;

      runtime.unmount();

      expect(webgl.disposed).toBe(true);
      expect(env.image.disposed).toBe(1);
    });
  });

  describe("touch scrolling", () => {
    const finger = (y: number, x = 100): TouchPoint => ({ identifier: 5, clientX: x, clientY: y });

    // xterm scrolls through its layout-backed viewport, which jsdom cannot move, so these tests
    // read the scroll requests the runtime makes instead of the resulting viewport position.
    function scrollable() {
      const mounted = mountRuntime();
      const scrollLines = vi.spyOn(mounted.terminal(), "scrollLines");
      return { ...mounted, scrolledBy: () => scrollLines.mock.calls.map(([amount]) => amount) };
    }

    it("scrolls the buffer by whole lines as a finger drags vertically", () => {
      const { root, scrolledBy } = scrollable();

      touch(root, "touchstart", { touches: [finger(100)] });
      // Rows are 18px tall when the renderer has not measured them: 54px down shows 3 older lines.
      const move = touch(root, "touchmove", { touches: [finger(154)] });

      expect(scrolledBy()).toEqual([-3]);
      expect(move.defaultPrevented).toBe(true);

      // Partial rows accumulate instead of being dropped.
      touch(root, "touchmove", { touches: [finger(163)] });
      expect(scrolledBy()).toEqual([-3]);
      touch(root, "touchmove", { touches: [finger(172)] });
      expect(scrolledBy()).toEqual([-3, -1]);

      // Dragging back up scrolls towards newer output.
      touch(root, "touchmove", { touches: [finger(136)] });
      expect(scrolledBy()).toEqual([-3, -1, 2]);
    });

    it("leaves horizontal drags to the swipe gesture", () => {
      const { root, scrolledBy } = scrollable();

      touch(root, "touchstart", { touches: [finger(100, 100)] });
      const move = touch(root, "touchmove", { touches: [finger(104, 180)] });
      touch(root, "touchmove", { touches: [finger(200, 180)] });

      expect(scrolledBy()).toEqual([]);
      expect(move.defaultPrevented).toBe(false);
    });

    it("ignores movement too small to be a drag", () => {
      const { root, scrolledBy } = scrollable();

      touch(root, "touchstart", { touches: [finger(100)] });
      const move = touch(root, "touchmove", { touches: [finger(106)] });

      expect(scrolledBy()).toEqual([]);
      expect(move.defaultPrevented).toBe(false);
    });

    it("does not scroll for multi-finger gestures or fingers it is not tracking", () => {
      const { root, scrolledBy } = scrollable();
      const other: TouchPoint = { identifier: 9, clientX: 100, clientY: 300 };

      touch(root, "touchstart", { touches: [finger(100), other] });
      touch(root, "touchmove", { touches: [finger(190)] });
      expect(scrolledBy()).toEqual([]);

      touch(root, "touchstart", { touches: [finger(100)] });
      touch(root, "touchmove", { touches: [finger(190), other] });
      touch(root, "touchmove", { touches: [other] });
      expect(scrolledBy()).toEqual([]);
    });

    it("starts a fresh drag after the finger lifts or the touch is cancelled", () => {
      const { root, scrolledBy } = scrollable();

      touch(root, "touchstart", { touches: [finger(100)] });
      touch(root, "touchmove", { touches: [finger(127)] });
      expect(scrolledBy()).toEqual([-1]);
      touch(root, "touchend", { changedTouches: [finger(127)] });
      touch(root, "touchmove", { touches: [finger(190)] });
      expect(scrolledBy()).toEqual([-1]);

      touch(root, "touchstart", { touches: [finger(100)] });
      touch(root, "touchcancel");
      touch(root, "touchmove", { touches: [finger(190)] });
      expect(scrolledBy()).toEqual([-1]);

      // A lifted finger that is not the tracked one does not end the drag while others remain.
      touch(root, "touchstart", { touches: [finger(100)] });
      touch(root, "touchend", {
        touches: [finger(100)],
        changedTouches: [{ identifier: 9, clientX: 0, clientY: 0 }],
      });
      touch(root, "touchmove", { touches: [finger(118)] });
      expect(scrolledBy()).toEqual([-1, -1]);
    });

    it("stops scrolling once unmounted", () => {
      const { runtime, root, scrolledBy } = scrollable();

      runtime.unmount();
      touch(root, "touchstart", { touches: [finger(100)] });
      touch(root, "touchmove", { touches: [finger(190)] });

      expect(scrolledBy()).toEqual([]);
    });
  });

  describe("find", () => {
    function withMatches() {
      const mounted = mountRuntime();
      write(
        mounted.runtime,
        lines(60, (index) => (index % 20 === 3 ? `needle ${index}` : `line ${index}`)),
      );
      mounted.findResults.length = 0;
      return mounted;
    }

    it("reports match counts and steps through matches in both directions", () => {
      const { runtime, findResults } = withMatches();

      runtime.find.search("needle");
      expect(findResults.at(-1)).toMatchObject({ resultCount: 3, limited: false });
      const first = findResults.at(-1)?.resultIndex;

      runtime.find.search("needle", "previous");
      const previous = findResults.at(-1)?.resultIndex;
      runtime.find.search("needle", "next");

      expect(previous).not.toBe(first);
      expect(findResults.at(-1)?.resultIndex).toBe(first);
    });

    it("reports no matches for text that is not in the buffer", () => {
      const { runtime, findResults } = withMatches();

      runtime.find.search("absent");

      expect(findResults.at(-1)).toMatchObject({ resultCount: 0, placement: "top" });
    });

    it("clears the results and can search again afterwards", () => {
      const { runtime, findResults } = withMatches();
      runtime.find.search("needle");

      runtime.find.clear();
      expect(findResults.at(-1)).toEqual({
        resultIndex: -1,
        resultCount: 0,
        limited: false,
        placement: "top",
      });

      runtime.find.search("needle");
      expect(findResults.at(-1)).toMatchObject({ resultCount: 3 });
    });

    it("moves the find widget below a match it would otherwise cover", () => {
      const { runtime, findResults, terminal } = withMatches();
      const element = terminal().element as HTMLElement;
      const screen = element.querySelector(".xterm-screen") as HTMLElement;
      const rect = (box: Partial<DOMRect>) => () => box as DOMRect;
      element.getBoundingClientRect = rect({ top: 0, right: 800 });
      // 10px by 20px cells.
      screen.getBoundingClientRect = rect({ top: 0, left: 0, width: 800, height: 480 });
      runtime.find.search("needle");
      const selection = terminal().getSelectionPosition();
      if (!selection) throw new Error("search selected no match");
      const matchTop = (selection.start.y - terminal().buffer.active.viewportY) * 20;

      // The match sits in the left columns: a narrow widget at the top right does not reach it.
      runtime.find.setWidgetSize({ width: 200, height: matchTop + 40 });
      expect(findResults.at(-1)?.placement).toBe("top");

      // A widget spanning the full width covers the match's row.
      runtime.find.setWidgetSize({ width: 800, height: matchTop + 40 });
      expect(findResults.at(-1)?.placement).toBe("bottom");

      // A widget that ends above the match's row leaves it visible.
      runtime.find.setWidgetSize({ width: 800, height: matchTop });
      expect(findResults.at(-1)?.placement).toBe("top");
    });

    it("re-reports the result as the buffer scrolls during a search, and not after it ends", () => {
      const { runtime, findResults } = withMatches();
      runtime.find.search("needle");
      const reported = findResults.length;

      // The search addon only recounts after its own debounce, so a report inside the write
      // window comes from the scroll itself.
      write(runtime, "\r\nscrolls the buffer");
      expect(findResults.length).toBeGreaterThan(reported);
      expect(findResults.at(-1)).toMatchObject({ resultCount: 3 });

      runtime.find.clear();
      const afterClear = findResults.length;
      write(runtime, "\r\nscrolls again");
      expect(findResults).toHaveLength(afterClear);
    });

    it("keeps the inspected lines in view while new output arrives during a search", () => {
      const { runtime, terminal } = withMatches();
      // jsdom cannot move xterm's viewport, so read where the runtime asks it to stay.
      const scrollToLine = vi.spyOn(terminal(), "scrollToLine");
      runtime.find.search("needle");
      const inspected = terminal().buffer.active.viewportY;

      write(runtime, `\r\n${lines(30, (index) => `new output ${index}`)}`);

      expect(scrollToLine).toHaveBeenCalled();
      expect(scrollToLine.mock.calls.every(([line]) => line === inspected)).toBe(true);

      // Once the search ends the viewport is free to follow the newest output again.
      runtime.find.clear();
      scrollToLine.mockClear();
      write(runtime, `\r\n${lines(10, (index) => `tail ${index}`)}`);
      expect(scrollToLine).not.toHaveBeenCalled();
    });

    it("does not pin the viewport when the search found nothing", () => {
      const { runtime, terminal } = withMatches();
      const scrollToLine = vi.spyOn(terminal(), "scrollToLine");
      runtime.find.search("absent");

      write(runtime, `\r\n${lines(30, (index) => `new output ${index}`)}`);

      expect(scrollToLine).not.toHaveBeenCalled();
    });
  });
});
