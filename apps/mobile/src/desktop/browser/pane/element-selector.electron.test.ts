import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createElementSelectorController,
  executeWebviewJavaScript,
  type BrowserElementSelection,
  type ElementSelectorOutcome,
  type ElementSelectorRuntime,
  type ElementSelectorWebview,
} from "./element-selector.electron";

function selectorHarness() {
  let installed: ((state: "installed" | "loading" | "unavailable") => void) | undefined;
  let result: ((selection: BrowserElementSelection | null) => void) | undefined;
  let timeout: (() => void) | undefined;
  const cleared: string[] = [];
  const destroyed: string[] = [];
  const stopped: string[] = [];
  const cancelledTimeouts: number[] = [];
  const runtime: ElementSelectorRuntime = {
    token: () => "session-1",
    install: () =>
      new Promise((resolve) => {
        installed = resolve;
      }),
    watch: (_webview, token, onResult) => {
      result = onResult;
      return () => stopped.push(token);
    },
    clear: (_webview, token) => cleared.push(token),
    destroy: (_webview, token) => destroyed.push(token),
    timeout: (callback) => {
      timeout = callback;
      return 7;
    },
    cancelTimeout: (id) => cancelledTimeouts.push(id),
  };
  const webview = { isConnected: true, isLoading: () => false } as ElementSelectorWebview;
  return {
    runtime,
    webview,
    cleared,
    destroyed,
    stopped,
    cancelledTimeouts,
    install: (state: "installed" | "loading" | "unavailable") => installed?.(state),
    select: (selection: BrowserElementSelection | null) => result?.(selection),
    expire: () => timeout?.(),
  };
}

async function settleInstallation(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("element selector owner", () => {
  it("owns installation through selected completion", async () => {
    const harness = selectorHarness();
    const outcomes: ElementSelectorOutcome[] = [];
    const controller = createElementSelectorController(harness.runtime);

    expect(
      controller.start({
        webview: harness.webview,
        mode: "annotate",
        onFinish: (outcome) => outcomes.push(outcome),
      }),
    ).toBe("started");
    harness.install("installed");
    await settleInstallation();
    const selection: BrowserElementSelection = {
      url: "https://example.test/form",
      selector: "#submit",
      tag: "button",
      text: "Submit",
      outerHTML: '<button id="submit">Submit</button>',
      computedStyles: {},
      boundingRect: { x: 10, y: 20, width: 80, height: 30 },
      reactSource: null,
      parentChain: ["form"],
      children: [],
    };
    harness.select(selection);

    expect(outcomes).toEqual([
      {
        type: "selected",
        mode: "annotate",
        selection,
      },
    ]);
    expect(harness.stopped).toEqual(["session-1"]);
    expect(harness.cancelledTimeouts).toEqual([7]);
  });

  it("cleans up a cancelled session even when guest installation finishes late", async () => {
    const harness = selectorHarness();
    const outcomes: ElementSelectorOutcome[] = [];
    const controller = createElementSelectorController(harness.runtime);

    controller.start({
      webview: harness.webview,
      mode: "screenshot",
      onFinish: (outcome) => outcomes.push(outcome),
    });
    controller.cancel();
    harness.install("installed");
    await settleInstallation();

    expect(outcomes).toEqual([{ type: "cancelled" }]);
    expect(harness.cleared).toEqual(["session-1"]);
    expect(harness.destroyed).toEqual(["session-1"]);
  });

  it("destroys the guest session when selection times out", () => {
    const harness = selectorHarness();
    const outcomes: ElementSelectorOutcome[] = [];
    const controller = createElementSelectorController(harness.runtime);

    controller.start({
      webview: harness.webview,
      mode: "annotate",
      onFinish: (outcome) => outcomes.push(outcome),
    });
    harness.expire();

    expect(outcomes).toEqual([{ type: "failed", reason: "timeout" }]);
    expect(harness.destroyed).toEqual(["session-1"]);
  });
});

describe("element selector in a guest page", () => {
  const SELECTION: BrowserElementSelection = {
    url: "https://example.test/form",
    selector: "#submit",
    tag: "button",
    text: "Submit",
    outerHTML: '<button id="submit">Submit</button>',
    computedStyles: {},
    boundingRect: { x: 10, y: 20, width: 80, height: 30 },
    reactSource: null,
    parentChain: ["form"],
    children: [],
  };

  /** A guest page that answers the scripts the selector injects. */
  function guestPage(options: { installation?: (token: string) => unknown } = {}) {
    const scripts: string[] = [];
    const guest = {
      token: "",
      result: null as Record<string, unknown> | null,
      failNextPoll: false,
    };
    const executeJavaScript = vi.fn(async (code: string): Promise<unknown> => {
      scripts.push(code);
      const installing = /var sessionToken = ("[^"]+");/.exec(code);
      if (installing) {
        guest.token = JSON.parse(installing[1] ?? '""') as string;
        return options.installation
          ? options.installation(guest.token)
          : { installed: true, sessionToken: guest.token };
      }
      if (code.startsWith("JSON.stringify(")) {
        if (guest.failNextPoll) {
          guest.failNextPoll = false;
          throw new Error("guest navigated");
        }
        return JSON.stringify(guest.result);
      }
      if (code.includes("window.__paseoSelectorResult = null")) guest.result = null;
      return null;
    });
    const webview = {
      isConnected: true,
      isLoading: () => false,
      executeJavaScript,
    } as unknown as ElementSelectorWebview;
    return { webview, scripts, guest };
  }

  function startSelector(page: ReturnType<typeof guestPage>, mode: "annotate" | "screenshot") {
    const outcomes: ElementSelectorOutcome[] = [];
    const controller = createElementSelectorController();
    const result = controller.start({
      webview: page.webview,
      mode,
      onFinish: (outcome) => outcomes.push(outcome),
    });
    return { controller, outcomes, result };
  }

  async function poll(): Promise<void> {
    await vi.advanceTimersByTimeAsync(200); // virtual time
  }

  beforeEach(() => {
    vi.stubGlobal("window", globalThis);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("installs the picker, polls for the pick and reports it without bookkeeping fields", async () => {
    const page = guestPage();
    const { outcomes, result } = startSelector(page, "screenshot");
    expect(result).toBe("started");
    await vi.advanceTimersByTimeAsync(0); // virtual time
    expect(page.scripts[0]).toContain("window.__paseoSelector = { destroy: destroy");

    await poll();
    expect(outcomes).toEqual([]);

    page.guest.result = { ...SELECTION, __paseoSessionToken: page.guest.token };
    await poll();

    expect(outcomes).toEqual([{ type: "selected", mode: "screenshot", selection: SELECTION }]);
    expect(page.guest.result).toBeNull();
    const pollsSoFar = page.scripts.length;
    await vi.advanceTimersByTimeAsync(31_000); // virtual time
    expect(page.scripts).toHaveLength(pollsSoFar);
    expect(outcomes).toHaveLength(1);
  });

  it("treats Escape inside the guest as a cancellation", async () => {
    const page = guestPage();
    const { outcomes } = startSelector(page, "annotate");
    await vi.advanceTimersByTimeAsync(0); // virtual time

    page.guest.result = { __cancelled: true, __paseoSessionToken: page.guest.token };
    await poll();

    expect(outcomes).toEqual([{ type: "cancelled" }]);
  });

  it("keeps polling through a failed read of the guest", async () => {
    const page = guestPage();
    const { outcomes } = startSelector(page, "annotate");
    await vi.advanceTimersByTimeAsync(0); // virtual time
    page.guest.result = { ...SELECTION, __paseoSessionToken: page.guest.token };
    page.guest.failNextPoll = true;

    await poll();
    expect(outcomes).toEqual([]);
    await poll();

    expect(outcomes).toEqual([{ type: "selected", mode: "annotate", selection: SELECTION }]);
  });

  it.each([
    [
      "a document that is still loading",
      (token: string) => ({ installed: false, reason: "document-loading", sessionToken: token }),
      "loading",
    ],
    [
      "a guest that refused the script",
      (token: string) => ({ installed: false, sessionToken: token }),
      "unavailable",
    ],
    [
      "an answer for another session",
      () => ({ installed: true, sessionToken: "stale" }),
      "unavailable",
    ],
    ["no answer", () => null, "unavailable"],
  ])("fails for %s", async (_label, installation, reason) => {
    const page = guestPage({ installation });
    const { outcomes } = startSelector(page, "annotate");

    await vi.advanceTimersByTimeAsync(0); // virtual time

    expect(outcomes).toEqual([{ type: "failed", reason }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("tears the picker down when the guest cannot run the script", async () => {
    const page = guestPage({
      installation: () => {
        throw new Error("guest crashed");
      },
    });
    const { outcomes } = startSelector(page, "annotate");

    await vi.advanceTimersByTimeAsync(0); // virtual time

    expect(outcomes).toEqual([{ type: "failed", reason: "unavailable" }]);
    expect(page.scripts.at(-1)).toBe(
      `if (window.__paseoSelector?.sessionToken === ${JSON.stringify(page.guest.token)}) window.__paseoSelector.destroy();`,
    );
  });

  it("gives up after thirty seconds without a pick", async () => {
    const page = guestPage();
    const { outcomes } = startSelector(page, "annotate");

    await vi.advanceTimersByTimeAsync(29_999); // virtual time
    expect(outcomes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1); // virtual time

    expect(outcomes).toEqual([{ type: "failed", reason: "timeout" }]);
    expect(page.scripts.at(-1)).toContain("window.__paseoSelector.destroy();");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the guest picker and any stale result when cancelled from the toolbar", async () => {
    const page = guestPage();
    const { controller, outcomes } = startSelector(page, "annotate");
    await vi.advanceTimersByTimeAsync(0); // virtual time
    page.guest.result = { ...SELECTION, __paseoSessionToken: page.guest.token };

    controller.cancel();
    controller.cancel();

    expect(outcomes).toEqual([{ type: "cancelled" }]);
    expect(page.guest.result).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("replaces a running selection with a new one using a fresh session", async () => {
    const page = guestPage();
    const first = startSelector(page, "annotate");
    await vi.advanceTimersByTimeAsync(0); // virtual time
    const firstToken = page.guest.token;
    const outcomes: ElementSelectorOutcome[] = [];

    first.controller.start({
      webview: page.webview,
      mode: "screenshot",
      onFinish: (outcome) => outcomes.push(outcome),
    });
    await vi.advanceTimersByTimeAsync(0); // virtual time

    expect(first.outcomes).toEqual([{ type: "cancelled" }]);
    expect(page.guest.token).not.toBe(firstToken);
    first.controller.stopForWebview({ isConnected: true } as ElementSelectorWebview);
    expect(outcomes).toEqual([]);
    first.controller.stopForWebview(page.webview);
    expect(outcomes).toEqual([{ type: "cancelled" }]);
  });

  it("does not start on a detached or loading webview", () => {
    const page = guestPage();
    const controller = createElementSelectorController();
    const onFinish = vi.fn();

    expect(
      controller.start({
        webview: { isConnected: false } as ElementSelectorWebview,
        mode: "annotate",
        onFinish,
      }),
    ).toBe("unavailable");
    expect(
      controller.start({
        webview: { isConnected: true, isLoading: () => true } as ElementSelectorWebview,
        mode: "annotate",
        onFinish,
      }),
    ).toBe("loading");
    expect(page.scripts).toEqual([]);
    expect(onFinish).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("executeWebviewJavaScript", () => {
  it("runs code in an attached guest and returns its result", async () => {
    const executeJavaScript = vi.fn(async () => 42);
    const webview = { isConnected: true, executeJavaScript } as unknown as ElementSelectorWebview;

    await expect(executeWebviewJavaScript(webview, "6 * 7")).resolves.toBe(42);
    expect(executeJavaScript).toHaveBeenCalledWith("6 * 7");
  });

  it("resolves to null for a detached guest or one that cannot run scripts yet", async () => {
    const executeJavaScript = vi.fn(async () => 42);
    const detached = { isConnected: false, executeJavaScript } as unknown as ElementSelectorWebview;

    await expect(executeWebviewJavaScript(detached, "1")).resolves.toBeNull();
    expect(executeJavaScript).not.toHaveBeenCalled();
    await expect(
      executeWebviewJavaScript({ isConnected: true } as ElementSelectorWebview, "1"),
    ).resolves.toBeNull();
  });

  it("turns a synchronous guest failure into a rejection", async () => {
    const failure = new Error("guest is not attached to the DOM");
    const webview = {
      isConnected: true,
      executeJavaScript: () => {
        throw failure;
      },
    } as unknown as ElementSelectorWebview;

    await expect(executeWebviewJavaScript(webview, "1")).rejects.toBe(failure);
  });
});
