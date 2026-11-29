/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScrollToMessageOccurrence, StreamViewportHandle } from "../strategy";
import { createFindViewport } from "./viewport.web";

const HIGHLIGHT = "paseo-chat-find-test";

class FakeHighlight {
  readonly ranges: Range[];
  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}

let highlights: Map<string, FakeHighlight>;
let frames: FrameRequestCallback[];
let now: number;
let root: HTMLElement;

/** Runs the animation frames queued so far; frames they queue wait for the next call. */
function runFrame() {
  const queued = frames;
  frames = [];
  for (const callback of queued) callback(now);
}

function mountRows(html: string) {
  root.innerHTML = html;
}

function row(id: string, content: string, attributes = ""): string {
  return `<div data-history-row-id="${id}" data-message-id="m1" ${attributes}><div data-message-text="true">${content}</div></div>`;
}

/** jsdom has no layout: a row is "laid out" once it reports a height. */
function layOut(top = 0) {
  for (const element of root.querySelectorAll<HTMLElement>("[data-history-row-id]")) {
    element.getBoundingClientRect = () => ({ height: 40, top }) as DOMRect;
  }
}

function createHarness(visible = true) {
  const state = { visible };
  const viewport = {
    scrollToBottom: vi.fn(),
    prepareForViewportChange: vi.fn(),
    scrollToMessage: vi.fn<NonNullable<StreamViewportHandle["scrollToMessage"]>>(),
  };
  const revealLoadedMessage = vi.fn((_: string) => true);
  const operations = createFindViewport({
    getBindings: () => ({
      viewportRef: { current: viewport },
      revealLoadedMessage,
      visibleMessageIds: { has: () => state.visible },
    }),
    getRoot: () => root,
    highlightName: HIGHLIGHT,
  });
  return { state, viewport, revealLoadedMessage, operations };
}

function highlightedText(): string | undefined {
  return highlights.get(HIGHLIGHT)?.ranges[0]?.toString();
}

beforeEach(() => {
  highlights = new Map();
  frames = [];
  now = 1_000;
  root = document.createElement("div");
  document.body.append(root);
  vi.stubGlobal("CSS", {
    escape: (value: string) => value.replace(/["\\]/g, "\\$&"),
    highlights,
  });
  vi.stubGlobal("Highlight", FakeHighlight);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => {
    frames = [];
  });
  vi.spyOn(performance, "now").mockImplementation(() => now);
});

afterEach(() => {
  root.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("chat find viewport", () => {
  it("clears its own highlight", () => {
    const { operations } = createHarness();
    highlights.set(HIGHLIGHT, new FakeHighlight());
    highlights.set("other", new FakeHighlight());

    operations.clear();

    expect([...highlights.keys()]).toEqual(["other"]);
  });

  it("scrolls to the message, highlights the requested occurrence and reports its position", async () => {
    mountRows(row("m1:0", "<p>alpha beta</p>") + row("m1:1", "<p>beta gamma beta</p>"));
    layOut();
    const { viewport, operations, revealLoadedMessage } = createHarness();

    const revealed = operations.reveal("m1", "beta", 1, new AbortController().signal);
    runFrame();

    await expect(revealed).resolves.toEqual({ occurrence: 1, count: 3 });
    expect(revealLoadedMessage).not.toHaveBeenCalled();
    expect(viewport.scrollToMessage).toHaveBeenNthCalledWith(1, "m1");
    expect(viewport.scrollToMessage.mock.calls[1]?.[0]).toBe("m1");
    const highlight = highlights.get(HIGHLIGHT)?.ranges[0];
    expect(highlight?.toString()).toBe("beta");
    expect(highlight?.startContainer.textContent).toBe("beta gamma beta");
    expect(highlight?.startOffset).toBe(0);
  });

  it("selects the last occurrence for a negative index and clamps one past the end", async () => {
    mountRows(row("m1:0", "<p>one beta two beta</p>"));
    layOut();
    const { operations } = createHarness();

    const last = operations.reveal("m1", "beta", -1, new AbortController().signal);
    runFrame();
    await expect(last).resolves.toEqual({ occurrence: 1, count: 2 });

    const clamped = operations.reveal("m1", "beta", 9, new AbortController().signal);
    runFrame();
    await expect(clamped).resolves.toEqual({ occurrence: 1, count: 2 });
    expect(highlights.get(HIGHLIGHT)?.ranges[0]?.startOffset).toBe("one beta two ".length);
  });

  it("reports no occurrences when the rendered message does not contain the query", async () => {
    mountRows(row("m1:0", "<p>nothing relevant</p>"));
    layOut();
    const { viewport, operations } = createHarness();

    const revealed = operations.reveal("m1", "beta", 0, new AbortController().signal);
    runFrame();

    await expect(revealed).resolves.toEqual({ occurrence: 0, count: 0 });
    expect(viewport.scrollToMessage).toHaveBeenCalledTimes(1);
    expect(highlights.has(HIGHLIGHT)).toBe(false);
  });

  it("asks for an unmounted message to be revealed until its rows appear", async () => {
    const { state, viewport, operations, revealLoadedMessage } = createHarness(false);

    const revealed = operations.reveal("m1", "beta", 0, new AbortController().signal);
    runFrame();
    runFrame();
    expect(revealLoadedMessage.mock.calls).toEqual([["m1"], ["m1"]]);
    expect(viewport.scrollToMessage).not.toHaveBeenCalled();

    state.visible = true;
    mountRows(row("m1:0", "<p>beta</p>"));
    layOut();
    runFrame();

    await expect(revealed).resolves.toEqual({ occurrence: 0, count: 1 });
    expect(revealLoadedMessage).toHaveBeenCalledTimes(2);
  });

  it("waits for the rows to be laid out and for a streaming row to finish", async () => {
    mountRows(row("m1:0", '<p>beta</p><span aria-busy="true"></span>'));
    const { viewport, operations } = createHarness();
    let settled = false;

    const revealed = operations.reveal("m1", "beta", 0, new AbortController().signal);
    void revealed.then(() => {
      settled = true;
    });
    runFrame();
    // Scrolling starts once, however many frames the message takes to settle.
    expect(viewport.scrollToMessage).toHaveBeenCalledTimes(1);

    layOut();
    runFrame();
    await Promise.resolve();
    expect(settled).toBe(false);

    root.querySelector('[aria-busy="true"]')?.remove();
    runFrame();

    await expect(revealed).resolves.toEqual({ occurrence: 0, count: 1 });
    expect(viewport.scrollToMessage).toHaveBeenCalledTimes(2);
  });

  it("keeps the occurrence pinned to its row while the viewport settles on it", async () => {
    mountRows(
      row("m1:0", "<p>beta first</p>") +
        row("m1:1", "<p>second beta, third beta</p>") +
        '<div data-chat-find-widget="true"></div>',
    );
    layOut();
    const widget = root.querySelector<HTMLElement>('[data-chat-find-widget="true"]')!;
    widget.getBoundingClientRect = () => ({ height: 36 }) as DOMRect;
    const { viewport, operations } = createHarness();
    const signal = new AbortController().signal;

    const revealed = operations.reveal("m1", "beta", 2, signal);
    runFrame();
    await revealed;

    const occurrence = viewport.scrollToMessage.mock.calls[1]?.[1] as ScrollToMessageOccurrence;
    expect(occurrence.signal).toBe(signal);
    highlights.clear();
    Range.prototype.getBoundingClientRect = () => ({ top: 300 }) as DOMRect;
    try {
      // The target sits below the find widget, with a little clearance.
      expect(occurrence.targetTop()).toBe(300 - 36 - 8);
      expect(highlightedText()).toBe("beta");
      expect(highlights.get(HIGHLIGHT)?.ranges[0]?.startOffset).toBe("second beta, third ".length);

      // An earlier row unmounting mid-scroll does not change which occurrence is meant.
      root.querySelector('[data-history-row-id="m1:0"]')?.remove();
      expect(occurrence.targetTop()).toBe(300 - 36 - 8);

      // Once the row itself no longer renders the match there is nothing to settle on.
      root.querySelector('[data-history-row-id="m1:1"] p')!.textContent = "rewritten";
      expect(occurrence.targetTop()).toBeNull();
    } finally {
      Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
    }
  });

  it("rejects as cancelled when the search is aborted, and stops polling", async () => {
    const { operations, revealLoadedMessage } = createHarness(false);
    const abort = new AbortController();

    const revealed = operations.reveal("m1", "beta", 0, abort.signal);
    runFrame();
    abort.abort();

    await expect(revealed).rejects.toThrow("Search cancelled");
    runFrame();
    expect(revealLoadedMessage).toHaveBeenCalledTimes(1);
  });

  it("rejects as cancelled when the signal was aborted before the first frame", async () => {
    const { operations, revealLoadedMessage } = createHarness(false);
    const signal = {
      aborted: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as AbortSignal;

    const revealed = operations.reveal("m1", "beta", 0, signal);
    runFrame();

    await expect(revealed).rejects.toThrow("Search cancelled");
    expect(revealLoadedMessage).not.toHaveBeenCalled();
  });

  it("gives up after five seconds when the match never becomes revealable", async () => {
    const { operations } = createHarness(false);

    const revealed = operations.reveal("m1", "beta", 0, new AbortController().signal);
    now += 4_999;
    runFrame();
    expect(frames).toHaveLength(1);

    now += 1;
    runFrame();

    await expect(revealed).rejects.toThrow("Could not reveal this match; retry");
    expect(frames).toHaveLength(0);
  });
});
