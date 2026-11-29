// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
}));
vi.mock("mermaid", () => ({ default: mermaid }));

interface Deferred {
  resolve: (svg: string) => void;
  reject: (error: Error) => void;
}

/** Messages the runtime posted to the React Native host, decoded. */
let toNative: unknown[] = [];
/** Messages the runtime posted to the embedding web page. */
let toParent: unknown[] = [];
let messageListeners: EventListener[] = [];
const parentWindow = { postMessage: (message: unknown) => toParent.push(message) };

function svg(viewBox: string | null): string {
  return viewBox ? `<svg viewBox="${viewBox}"><g></g></svg>` : "<svg><g></g></svg>";
}

function request(revision: number, overrides: Record<string, unknown> = {}) {
  return {
    type: "render",
    revision,
    source: `graph TD\nA-->${revision}`,
    colorScheme: "dark",
    interactive: false,
    ...overrides,
  };
}

async function loadRuntime() {
  await import("./entry");
  const receive = window.__PASEO_MERMAID_RUNTIME_RECEIVE__;
  if (!receive) throw new Error("the runtime did not install its receiver");
  return receive;
}

/** Runs the queued drain and lets every finished render post its result. */
async function settle() {
  await vi.advanceTimersByTimeAsync(0); // virtual time
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  toNative = [];
  toParent = [];
  document.head.innerHTML = '<meta name="viewport" content="initial">';
  document.body.innerHTML = '<div id="diagram"></div>';
  window.ReactNativeWebView = {
    postMessage: (data) => toNative.push(JSON.parse(data)),
  };
  // jsdom has no SVG geometry: give `viewBox` the browser's reading of the attribute.
  Object.defineProperty(SVGSVGElement.prototype, "viewBox", {
    configurable: true,
    get(this: SVGSVGElement) {
      const [, , width = 0, height = 0] = (this.getAttribute("viewBox") ?? "")
        .split(" ")
        .map(Number);
      return { baseVal: { width, height } };
    },
  });
  const addEventListener = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((type, listener, options) => {
    if (type === "message") messageListeners.push(listener as EventListener);
    addEventListener(type, listener, options);
  });
  mermaid.render.mockImplementation(async () => ({ svg: svg("0 0 320.2 180.6") }));
});
afterEach(() => {
  for (const listener of messageListeners) window.removeEventListener("message", listener);
  messageListeners = [];
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(SVGSVGElement.prototype, "viewBox");
  Reflect.deleteProperty(window, "ReactNativeWebView");
  Reflect.deleteProperty(window, "__PASEO_MERMAID_RUNTIME_RECEIVE__");
});

describe("Mermaid runtime page", () => {
  it("tells a React Native host its bridge is ready", async () => {
    await loadRuntime();
    expect(toNative).toEqual([{ type: "bridgeReady" }]);
    // At the top of its own window there is no embedding page to tell.
    expect(toParent).toEqual([]);
  });

  it("tells an embedding page too when it runs in a frame", async () => {
    vi.stubGlobal("parent", parentWindow);
    await loadRuntime();
    expect(toParent).toEqual([{ type: "bridgeReady" }]);
  });

  it("renders a request with the locked-down Mermaid settings and reports the diagram's own size", async () => {
    const receive = await loadRuntime();
    receive(request(1));
    await settle();

    expect(mermaid.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        theme: "dark",
        flowchart: { htmlLabels: false },
        class: { htmlLabels: false },
      }),
    );
    // A diagram's own init directive cannot loosen what was just set.
    const { secure } = mermaid.initialize.mock.calls[0][0] as { secure: string[] };
    expect(secure).toEqual(expect.arrayContaining(["securityLevel", "themeCSS", "themeVariables"]));
    expect(mermaid.render).toHaveBeenCalledWith("paseo-mermaid-1", "graph TD\nA-->1");

    const drawn = document.querySelector<SVGSVGElement>("#diagram svg");
    expect(drawn?.style.width).toBe("100%");
    expect(drawn?.style.maxWidth).toBe("100%");
    expect(drawn?.style.height).toBe("100%");
    // The viewBox, rounded up: the frame's current size plays no part.
    expect(toNative.at(-1)).toEqual({
      type: "rendered",
      revision: 1,
      source: "graph TD\nA-->1",
      colorScheme: "dark",
      height: 181,
      width: 321,
    });
  });

  it("uses Mermaid's default theme on a light surface", async () => {
    const receive = await loadRuntime();
    receive(request(1, { colorScheme: "light" }));
    await settle();
    expect(mermaid.initialize).toHaveBeenCalledWith(expect.objectContaining({ theme: "default" }));
  });

  it("measures the drawn box when the diagram has no viewBox", async () => {
    mermaid.render.mockImplementation(async () => ({ svg: svg(null) }));
    vi.spyOn(SVGElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 99.1,
      height: 40.5,
    } as DOMRect);
    const receive = await loadRuntime();
    receive(request(1));
    await settle();
    expect(toNative.at(-1)).toMatchObject({ type: "rendered", height: 41, width: 100 });
  });

  it("allows pinch zoom only for an interactive render", async () => {
    const receive = await loadRuntime();
    const viewport = () => document.querySelector('meta[name="viewport"]')?.getAttribute("content");
    receive(request(1));
    await settle();
    expect(viewport()).toContain("user-scalable=no");
    receive(request(2, { interactive: true }));
    await settle();
    expect(viewport()).toContain("maximum-scale=8");
    expect(viewport()).not.toContain("user-scalable=no");
  });

  it("reports a diagram Mermaid cannot render", async () => {
    mermaid.render.mockRejectedValue(new Error("Parse error on line 2"));
    const receive = await loadRuntime();
    receive(request(4));
    await settle();
    expect(toNative.at(-1)).toEqual({ type: "renderError", revision: 4 });
  });

  it("ignores anything that is not a render request", async () => {
    const receive = await loadRuntime();
    receive({ type: "render", revision: "1" });
    receive(null);
    await settle();
    expect(mermaid.render).not.toHaveBeenCalled();
    expect(toNative).toEqual([{ type: "bridgeReady" }]);
  });

  it("renders only the newest of several requests that arrive together", async () => {
    const receive = await loadRuntime();
    receive(request(1));
    receive(request(2));
    receive(request(3));
    await settle();
    expect(mermaid.render).toHaveBeenCalledTimes(1);
    expect(mermaid.render).toHaveBeenCalledWith("paseo-mermaid-3", "graph TD\nA-->3");
    expect(toNative.at(-1)).toMatchObject({ type: "rendered", revision: 3 });
  });

  it("drops the result of a render that was overtaken, whether it drew or failed", async () => {
    const pending: Deferred[] = [];
    mermaid.render.mockImplementation(
      () =>
        new Promise<{ svg: string }>((resolve, reject) =>
          pending.push({ resolve: (drawn) => resolve({ svg: drawn }), reject }),
        ),
    );
    const receive = await loadRuntime();
    receive(request(1));
    await settle();
    receive(request(2));
    pending[0].resolve(svg("0 0 10 10"));
    await settle();
    // The second starts only after the first has come back, and the first says nothing.
    expect(mermaid.render).toHaveBeenCalledTimes(2);
    expect(toNative).toEqual([{ type: "bridgeReady" }]);

    receive(request(3));
    pending[1].reject(new Error("stale failure"));
    await settle();
    expect(toNative).toEqual([{ type: "bridgeReady" }]);

    pending[2].resolve(svg("0 0 30 20"));
    await settle();
    expect(toNative.at(-1)).toMatchObject({ type: "rendered", revision: 3, width: 30, height: 20 });
  });

  it("says nothing when its page has no diagram element to draw into", async () => {
    document.body.innerHTML = "";
    const receive = await loadRuntime();
    receive(request(1));
    await settle();
    expect(toNative).toEqual([{ type: "bridgeReady" }]);
  });

  it("takes requests posted by the embedding page and by nobody else", async () => {
    vi.stubGlobal("parent", parentWindow);
    await loadRuntime();
    const post = (data: unknown, source: unknown) => {
      const event = new MessageEvent("message", { data });
      Object.defineProperty(event, "source", { value: source });
      window.dispatchEvent(event);
    };

    post(request(1), window);
    await settle();
    expect(mermaid.render).not.toHaveBeenCalled();

    post(request(1), parentWindow);
    await settle();
    expect(mermaid.render).toHaveBeenCalledTimes(1);
    expect(toParent.at(-1)).toMatchObject({ type: "rendered", revision: 1 });
  });
});
