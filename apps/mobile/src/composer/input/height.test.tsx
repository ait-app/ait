/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useComposerHeight as useNativeComposerHeight } from "./height.native";
import { useComposerHeight } from "./height.web";

const LINE_HEIGHT = 20;
const PADDING = 4;

let resizeCallbacks: Array<() => void> = [];
let observed: Element[] = [];
let disconnects = 0;

function mirror(): HTMLTextAreaElement {
  const element = document.body.querySelector<HTMLTextAreaElement>('textarea[aria-hidden="true"]');
  if (!element) throw new Error("the measuring mirror is not mounted");
  return element;
}

function createSource(width: number) {
  const source = document.createElement("textarea");
  let clientWidth = width;
  Object.defineProperty(source, "clientWidth", { get: () => clientWidth });
  source.style.lineHeight = `${LINE_HEIGHT}px`;
  source.style.paddingTop = `${PADDING}px`;
  source.style.paddingBottom = `${PADDING}px`;
  source.style.fontSize = "15px";
  document.body.appendChild(source);
  return {
    source,
    resize: (next: number) => {
      clientWidth = next;
      for (const callback of resizeCallbacks) callback();
    },
  };
}

beforeEach(() => {
  resizeCallbacks = [];
  observed = [];
  disconnects = 0;
  // The mirror wraps nothing in jsdom, so a line is a newline-separated row of its value.
  vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(
    function (this: HTMLTextAreaElement) {
      return this.value.split("\n").length * LINE_HEIGHT + PADDING * 2;
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resizeCallbacks.push(callback);
      }
      observe(element: Element) {
        observed.push(element);
      }
      disconnect() {
        disconnects += 1;
      }
    },
  );
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useComposerHeight on the web", () => {
  it("grows with the text between its bounds and reports the rendered lines", () => {
    const { source } = createSource(300);
    const textareaRef = { current: source };
    const onRenderedLinesChange = vi.fn();
    let text = "one";
    const getText = () => text;
    const { result } = renderHook(() =>
      useComposerHeight({
        getText,
        textareaRef,
        minHeight: 46,
        maxHeight: 100,
        onRenderedLinesChange,
      }),
    );

    expect(result.current.mode).toBe("measured");
    expect(result.current.style).toEqual({ height: 46, minHeight: 46, maxHeight: 100 });
    expect(result.current.scrollEnabled).toBe(false);
    expect(onRenderedLinesChange).toHaveBeenLastCalledWith(1);
    expect(mirror().style.width).toBe("300px");
    expect(mirror().style.fontSize).toBe("15px");

    text = "one\ntwo\nthree";
    act(() => {
      if (result.current.mode === "measured") result.current.onTextChange("one", text);
    });
    expect(result.current.style).toMatchObject({ height: 68 });
    expect(onRenderedLinesChange).toHaveBeenLastCalledWith(3);

    text = "1\n2\n3\n4\n5\n6\n7\n8";
    act(() => {
      if (result.current.mode === "measured") result.current.onTextChange("one\ntwo\nthree", text);
    });
    expect(result.current.style).toMatchObject({ height: 100 });
    expect(result.current.scrollEnabled).toBe(true);

    act(() => {
      if (result.current.mode === "measured") result.current.reset();
    });
    expect(result.current.style).toMatchObject({ height: 46 });
  });

  it("measures a trailing newline as a line of its own", () => {
    const { source } = createSource(300);
    const textareaRef = { current: source };
    let text = "";
    const getText = () => text;
    const { result } = renderHook(() =>
      useComposerHeight({
        getText,
        textareaRef,
        minHeight: 10,
        maxHeight: 500,
      }),
    );

    text = "one\n";
    act(() => {
      if (result.current.mode === "measured") result.current.onTextChange("", text);
    });

    expect(mirror().value).toBe("one\n ");
    expect(result.current.style).toMatchObject({ height: 48 });
  });

  it("measures the live editor value on input before onChangeText reports a composition", () => {
    const { source } = createSource(300);
    const textareaRef = { current: source };
    let text = "one";
    const getText = () => text;
    const { result } = renderHook(() =>
      useComposerHeight({
        getText,
        textareaRef,
        minHeight: 46,
        maxHeight: 100,
      }),
    );
    expect(result.current.style).toMatchObject({ height: 46 });

    // An IME writes the candidate into the DOM and fires `input` while `onChangeText` waits
    // for the composition to commit; the last published text (`getText`) is still stale.
    source.value = "one\ntwo\nthree";
    act(() => {
      source.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(getText()).toBe("one");
    expect(result.current.style).toMatchObject({ height: 68 });
  });

  it("re-measures when the editor's width changes, and only then", () => {
    const { source, resize } = createSource(300);
    const textareaRef = { current: source };
    const onRenderedLinesChange = vi.fn();
    renderHook(() =>
      useComposerHeight({
        getText: () => "text",
        textareaRef,
        minHeight: 46,
        maxHeight: 100,
        onRenderedLinesChange,
      }),
    );
    expect(observed).toEqual([source]);
    const measurements = onRenderedLinesChange.mock.calls.length;

    act(() => resize(300.4));
    expect(onRenderedLinesChange).toHaveBeenCalledTimes(measurements);

    act(() => resize(180));
    expect(onRenderedLinesChange).toHaveBeenCalledTimes(measurements + 1);
    expect(mirror().style.width).toBe("180px");
  });

  it("keeps the minimum height until the editor has a width, and cleans up its mirror", () => {
    const { source } = createSource(0);
    const textareaRef = { current: source };
    const onRenderedLinesChange = vi.fn();
    const { result, unmount } = renderHook(() =>
      useComposerHeight({
        getText: () => "a\nb\nc\nd",
        textareaRef,
        minHeight: 46,
        maxHeight: 100,
        onRenderedLinesChange,
      }),
    );

    expect(result.current.style).toMatchObject({ height: 46 });
    expect(onRenderedLinesChange).not.toHaveBeenCalled();

    unmount();
    expect(document.body.querySelector('textarea[aria-hidden="true"]')).toBeNull();
    expect(disconnects).toBe(1);
  });

  it("stays at the minimum height without an editor to measure", () => {
    const { result } = renderHook(() =>
      useComposerHeight({
        getText: () => "a\nb\nc\nd",
        textareaRef: { current: null },
        minHeight: 46,
        maxHeight: 100,
      }),
    );

    expect(result.current.style).toMatchObject({ height: 46 });
    expect(observed).toEqual([]);
  });
});

describe("useComposerHeight on native", () => {
  it("leaves the height to the native input within the given bounds", () => {
    const { result } = renderHook(() =>
      useNativeComposerHeight({
        getText: () => "anything",
        textareaRef: { current: null },
        minHeight: 30,
        maxHeight: 160,
      }),
    );

    expect(result.current).toEqual({
      mode: "intrinsic",
      style: { minHeight: 30, maxHeight: 160 },
      scrollEnabled: true,
    });
  });
});
