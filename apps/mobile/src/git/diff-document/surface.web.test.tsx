// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParsedDiffFile } from "@ait/protocol/messages";
import "@/i18n/i18next";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-context";
import type { InlineReviewActions } from "@/review";
import { DiffSurface } from "./surface.web";
import type { DiffPalette, DiffSurfaceProps } from "./types";
import { DiffDocumentWorkspaceCacheProvider } from "./workspace-cache";

const harness = vi.hoisted(() => ({
  copyToClipboard: vi.fn(async (_text: string) => undefined),
}));

vi.mock("@/utils/copy-to-clipboard", () => ({ copyToClipboard: harness.copyToClipboard }));
vi.mock("@/components/ui/overlay-scrollbar/dom-overlay-scrollbar", () => ({
  DomOverlayScrollbar: () => null,
}));
vi.mock("@/components/ui/context-menu", () => ({
  ContextMenu: ({ children }: { children: ReactNode }) => children,
  ContextMenuTrigger: ({ children }: { children: ReactNode }) => children,
  ContextMenuContent: ({ children, testID }: { children: ReactNode; testID: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  ContextMenuItem: ({
    children,
    testID,
    disabled,
    onSelect,
  }: {
    children: ReactNode;
    testID: string;
    disabled?: boolean;
    onSelect: () => void;
  }) => (
    <button role="menuitem" data-testid={testID} disabled={Boolean(disabled)} onClick={onSelect}>
      {children}
    </button>
  ),
  ContextMenuSeparator: () => <hr />,
}));
vi.mock("@/review", async () => {
  const { isInlineReviewEditorForTarget } = await import("@/review/geometry");
  return {
    isInlineReviewEditorForTarget,
    InlineReviewAddButton: ({
      onPress,
      style,
    }: {
      onPress: () => void;
      style: { left: number; top: number };
    }) => (
      <button
        data-testid="review-add"
        data-left={String(style.left)}
        data-top={String(style.top)}
        onClick={onPress}
      />
    ),
    InlineReviewThread: ({
      reviewTarget,
      height,
      viewportWidth,
      pinToViewport,
    }: {
      reviewTarget: { key: string };
      height: number;
      viewportWidth: number;
      pinToViewport: boolean;
    }) => (
      <div
        data-testid="review-thread"
        data-target={reviewTarget.key}
        data-height={String(height)}
        data-width={String(viewportWidth)}
        data-pinned={String(pinToViewport)}
      />
    ),
  };
});
vi.mock("./document-file-header", () => ({
  DocumentFileHeader: ({
    file,
    onToggleFile,
  }: {
    file: { path: string; fileIndex: number; isCollapsed: boolean };
    onToggleFile: (path: string) => void;
  }) => (
    <button
      data-testid={`diff-file-${file.fileIndex}-header`}
      data-collapsed={String(file.isCollapsed)}
      onClick={() => onToggleFile(file.path)}
    >
      {file.path}
    </button>
  ),
}));

/** Glyphs are 8px wide, so offsets in the assertions below are easy to read off. */
const CHAR_WIDTH = 8;
const VIEWPORT = { width: 800, height: 400 };
// With a 12px code font: 30px file header, then 18px rows. Row 0 of a hunk is its header.
const ROW = { context: 57, removed: 75, added: 93, lastAdded: 111 };
const SECOND_FILE_TOP = 121;

interface FakeContext {
  canvas: HTMLCanvasElement;
  texts: string[];
  drawImages: unknown[][];
}

const contexts = new Map<HTMLCanvasElement, FakeContext & Record<string, unknown>>();
let frames: Array<FrameRequestCallback | null> = [];
let resizeCallbacks: ResizeObserverCallback[] = [];
let resolveFonts: (() => void) | null = null;

function fakeContextFor(canvas: HTMLCanvasElement) {
  const existing = contexts.get(canvas);
  if (existing) return existing;
  const state: FakeContext & Record<string, unknown> = { canvas, texts: [], drawImages: [] };
  const context = new Proxy(state, {
    get(target, property) {
      if (property === "measureText") {
        return (text: string) => ({
          width: text.length * CHAR_WIDTH,
          actualBoundingBoxAscent: 8,
          actualBoundingBoxDescent: 2,
        });
      }
      if (property === "fillText") return (text: string) => target.texts.push(text);
      if (property === "drawImage") return (...args: unknown[]) => target.drawImages.push(args);
      if (property in target) return target[property as string];
      return () => undefined;
    },
    set(target, property, value) {
      target[property as string] = value;
      return true;
    },
  });
  contexts.set(canvas, context);
  return context;
}

/** Lets the font-loading promise chain run to its end. */
async function settleMicrotasks() {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

function flushFrames() {
  act(() => {
    while (frames.some(Boolean)) {
      const pending = frames;
      frames = [];
      for (const callback of pending) callback?.(0);
    }
  });
}

function resize(size: { width: number; height: number }) {
  act(() => {
    for (const callback of resizeCallbacks) {
      callback(
        [{ contentRect: size } as unknown as ResizeObserverEntry],
        {} as unknown as ResizeObserver,
      );
    }
    vi.advanceTimersByTime(200); // virtual time
  });
}

function diffFile(path: string): ParsedDiffFile {
  return {
    path,
    isNew: false,
    isDeleted: false,
    additions: 2,
    deletions: 1,
    hunks: [
      {
        oldStart: 1,
        oldCount: 2,
        newStart: 1,
        newCount: 3,
        lines: [
          { type: "header", content: "@@ -1,2 +1,3 @@" },
          { type: "context", content: "const a = 1;" },
          { type: "remove", content: "const b = 2;" },
          { type: "add", content: "const b = 3;" },
          { type: "add", content: "const c = 4;" },
        ],
      },
    ],
  };
}

const palette = new Proxy({ syntax: {} } as Record<string, unknown>, {
  get: (target, property) =>
    property in target ? target[property as string] : `${String(property)}`,
}) as unknown as DiffPalette;
const headerTypography = { family: "system-ui", size: 14, statSize: 12 };
const fileA = diffFile("src/a.ts");
const fileB = diffFile("src/b.ts");

function reviewActions(overrides: Partial<InlineReviewActions> = {}): InlineReviewActions {
  return {
    commentsByTarget: new Map(),
    editor: null,
    onStartComment: vi.fn(),
    onEditComment: vi.fn(),
    onCancelEditor: vi.fn(),
    onChangeEditorBody: vi.fn(),
    onSaveEditor: vi.fn(),
    onDeleteComment: vi.fn(),
    ...overrides,
  };
}

function surfaceProps(overrides: Partial<DiffSurfaceProps> = {}): DiffSurfaceProps {
  return {
    files: [fileA, fileB],
    displayPreferences: {
      layout: "unified",
      wrapLines: false,
      codeFontSize: 12,
      monoFontFamily: "Test Mono",
    },
    mode: { kind: "working" },
    collapseState: { paths: [], onChange: vi.fn() },
    palette,
    headerTypography,
    collapsedFilePaths: new Set<string>(),
    onToggleFile: vi.fn(),
    selectedPath: null,
    onSelectPath: vi.fn(),
    ...overrides,
  } as DiffSurfaceProps;
}

function toastApi(): ToastApi {
  return { show: vi.fn(), copied: vi.fn(), error: vi.fn() };
}

function Harness({ props, api }: { props: DiffSurfaceProps; api: ToastApi }) {
  return (
    <ToastApiProvider api={api}>
      <DiffDocumentWorkspaceCacheProvider>
        <DiffSurface {...props} />
      </DiffDocumentWorkspaceCacheProvider>
    </ToastApiProvider>
  );
}

/** Mounts the surface, sizes its viewport, lets the fonts load and paints the first frame. */
async function mountSurface(overrides: Partial<DiffSurfaceProps> = {}) {
  const api = toastApi();
  const props = surfaceProps(overrides);
  const view = render(<Harness props={props} api={api} />);
  flushFrames();
  resize(VIEWPORT);
  flushFrames();
  await act(async () => {
    resolveFonts?.();
    await settleMicrotasks();
  });
  flushFrames();
  return {
    api,
    props,
    rerender: (next: Partial<DiffSurfaceProps>) => {
      view.rerender(<Harness props={{ ...props, ...next } as DiffSurfaceProps} api={api} />);
      flushFrames();
    },
  };
}

/** The absolutely positioned section that carries a file's sticky header. */
function fileSection(fileIndex: number): HTMLElement {
  const section = screen
    .getByTestId(`diff-file-${fileIndex}-header`)
    .closest("[data-diff-header]")?.parentElement;
  if (!section) throw new Error(`file ${fileIndex} has no header section`);
  return section;
}

function scroller() {
  return screen.getByTestId("git-diff-scroll");
}

function mainCanvas() {
  return screen.getByTestId("git-diff-canvas") as HTMLCanvasElement;
}

function paintedText() {
  return contexts.get(mainCanvas())?.texts ?? [];
}

/** The x coordinate of the caret before `column` in a unified row. */
function columnX(column: number) {
  return 28 + 8 + column * CHAR_WIDTH;
}

/** jsdom has no PointerEvent, so a mouse event carries the pointer fields React reads. */
function pointer(
  type: string,
  target: EventTarget,
  init: MouseEventInit & { pointerId?: number; pointerType?: string } = {},
) {
  const { pointerId = 1, pointerType = "mouse", ...mouse } = init;
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...mouse });
  Object.assign(event, { pointerId, pointerType });
  act(() => {
    target.dispatchEvent(event);
  });
}

function drag(from: { x: number; y: number }, to: { x: number; y: number }) {
  pointer("pointerdown", scroller(), { button: 0, pointerId: 1, clientX: from.x, clientY: from.y });
  pointer("pointermove", scroller(), { pointerId: 1, clientX: to.x, clientY: to.y });
  pointer("pointerup", scroller(), { pointerId: 1, clientX: to.x, clientY: to.y });
}

/** What a native copy of the current selection puts on the clipboard, or null if nothing. */
function copiedSelection(): string | null {
  const setData = vi.fn();
  const event = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { setData } });
  act(() => {
    scroller().dispatchEvent(event);
  });
  return setData.mock.calls.length > 0 ? (setData.mock.calls[0][1] as string) : null;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("React", React);
  frames = [];
  resizeCallbacks = [];
  contexts.clear();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
    frames[handle - 1] = null;
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resizeCallbacks.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  const fontsReady = new Promise<void>((resolve) => {
    resolveFonts = resolve;
  });
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { load: vi.fn(() => fontsReady), ready: fontsReady },
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return fakeContextFor(this) as unknown as CanvasRenderingContext2D;
  } as unknown as HTMLCanvasElement["getContext"]);
  const captured = new Set<number>();
  HTMLElement.prototype.setPointerCapture = (pointerId: number) => void captured.add(pointerId);
  HTMLElement.prototype.hasPointerCapture = (pointerId: number) => captured.has(pointerId);
  HTMLElement.prototype.releasePointerCapture = (pointerId: number) =>
    void captured.delete(pointerId);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "fonts");
});

describe("web diff surface rendering", () => {
  it("draws nothing until the code font has loaded", async () => {
    const api = toastApi();
    render(<Harness props={surfaceProps()} api={api} />);
    resize(VIEWPORT);
    flushFrames();

    expect(screen.queryByTestId("diff-file-0-header")).toBeNull();
    expect(paintedText()).toEqual([]);
    expect(document.fonts.load).toHaveBeenCalledWith("400 12px Test Mono");
    expect(document.fonts.load).toHaveBeenCalledWith("600 12px Test Mono");
    expect(document.fonts.load).toHaveBeenCalledWith("400 14px system-ui");
  });

  it("paints the diff lines and places a header over each file", async () => {
    await mountSurface();

    expect(paintedText()).toEqual(
      expect.arrayContaining(["const a = 1;", "const b = 2;", "const b = 3;", "const c = 4;"]),
    );
    const canvas = mainCanvas();
    expect(canvas.style.width).toBe("800px");
    expect(canvas.style.height).toBe("400px");
    expect(canvas.style.fontFamily).toBe("Test Mono");

    const header = screen.getByTestId("diff-file-0-header").closest("[data-diff-header]");
    expect(header?.getAttribute("data-diff-header-path")).toBe("src/a.ts");
    expect(fileSection(0).style.top).toBe("0px");
    expect(fileSection(1).style.top).toBe(`${SECOND_FILE_TOP}px`);
    expect(fileSection(1).style.height).toBe("121px");
  });

  it("falls back to a monospace stack when no code font is configured", async () => {
    await mountSurface({
      displayPreferences: {
        layout: "unified",
        wrapLines: false,
        codeFontSize: 12,
        monoFontFamily: "  ",
      },
    });

    expect(mainCanvas().style.fontFamily).toContain("ui-monospace");
  });

  it("reserves scrollable room below the last line for floating controls", async () => {
    await mountSurface({ contentInsetBottom: 64 });

    const content = mainCanvas().parentElement as HTMLElement;
    // The document is shorter than the viewport, so the viewport height is the floor.
    expect(content.style.height).toBe(`${VIEWPORT.height + 64}px`);
  });

  it("pins the first visible file's header in a sticky canvas", async () => {
    await mountSurface();

    const sticky = screen.getByTestId("git-diff-sticky-header-0");
    const section = sticky.parentElement as HTMLElement;
    expect(section.style.display).toBe("block");
    expect(section.dataset.diffStickyHeaderPath).toBe("src/a.ts");
    expect(section.style.height).toBe("121px");
    expect(sticky.style.width).toBe("800px");
    expect(sticky.style.height).toBe("30px");
    expect(contexts.get(sticky as HTMLCanvasElement)?.texts).toEqual(
      expect.arrayContaining(["a.ts", "src"]),
    );
    const next = screen.getByTestId("git-diff-sticky-header-1").parentElement as HTMLElement;
    expect(next.dataset.diffStickyHeaderPath).toBe("src/b.ts");
  });

  it("moves the sticky header to the file scrolled to the top", async () => {
    await mountSurface();

    scroller().scrollTop = SECOND_FILE_TOP + 10;
    fireEvent.scroll(scroller());

    const second = screen.getByTestId("git-diff-sticky-header-1").parentElement as HTMLElement;
    expect(second.style.display).toBe("block");
    expect(second.style.top).toBe(`${SECOND_FILE_TOP}px`);
    // Nothing follows the last file, so the other slot is released.
    expect(
      (screen.getByTestId("git-diff-sticky-header-0").parentElement as HTMLElement).style.display,
    ).toBe("none");
  });

  it("gives each expanded file a horizontal scroller, and none when lines wrap", async () => {
    const { rerender } = await mountSurface({ collapsedFilePaths: new Set(["src/b.ts"]) });

    const scroll = screen.getByTestId("diff-file-0-horizontal-scroll");
    expect(scroll.style.top).toBe("30px");
    expect(scroll.style.height).toBe("91px");
    expect(screen.queryByTestId("diff-file-1-horizontal-scroll")).toBeNull();
    expect(screen.getByTestId("diff-file-1-header").dataset.collapsed).toBe("true");

    rerender({
      displayPreferences: {
        layout: "unified",
        wrapLines: true,
        codeFontSize: 12,
        monoFontFamily: "Test Mono",
      },
    });
    expect(screen.queryByTestId("diff-file-0-horizontal-scroll")).toBeNull();
  });

  it("repaints a file's text when it is scrolled sideways", async () => {
    await mountSurface();
    const before = paintedText().length;

    const scroll = screen.getByTestId("diff-file-0-horizontal-scroll");
    scroll.scrollLeft = 40;
    fireEvent.scroll(scroll);
    flushFrames();

    expect(paintedText().length).toBeGreaterThan(before);
  });

  it("forwards a header press to the collapse handler", async () => {
    const { props } = await mountSurface();

    fireEvent.click(screen.getByTestId("diff-file-1-header"));

    expect(props.onToggleFile).toHaveBeenCalledWith("src/b.ts");
  });
});

describe("web diff surface focus requests", () => {
  it("scrolls to the requested file and expands it if collapsed", async () => {
    const { props } = await mountSurface({
      mode: { kind: "working", focusPath: "src/b.ts", focusRequestId: 1 },
      collapsedFilePaths: new Set(["src/b.ts"]),
    });

    expect(props.onToggleFile).toHaveBeenCalledWith("src/b.ts");
    // The first file is 121px tall; the collapsed second file starts right after it.
    expect(scroller().scrollTop).toBe(SECOND_FILE_TOP);
  });

  it("does not jump back when the same request is rendered again", async () => {
    const mode = { kind: "working" as const, focusPath: "src/b.ts", focusRequestId: 1 };
    const { rerender } = await mountSurface({ mode });

    scroller().scrollTop = 0;
    rerender({ mode: { ...mode }, selectedPath: "src/a.ts" });
    expect(scroller().scrollTop).toBe(0);

    rerender({ mode: { ...mode, focusRequestId: 2 } });
    expect(scroller().scrollTop).toBe(SECOND_FILE_TOP);
  });
});

describe("web diff surface selection", () => {
  it("has nothing to copy before anything is selected", async () => {
    await mountSurface();

    expect(copiedSelection()).toBeNull();
    expect((screen.getByTestId("diff-source-copy-selection") as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("copies the source text a drag selects, across lines", async () => {
    await mountSurface();

    drag({ x: columnX(6), y: ROW.context }, { x: columnX(7), y: ROW.removed });

    expect(copiedSelection()).toBe("a = 1;\nconst b");
    expect((screen.getByTestId("diff-source-copy-selection") as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("copies the selection through the context menu and confirms it", async () => {
    const { api } = await mountSurface();
    drag({ x: columnX(0), y: ROW.added }, { x: columnX(5), y: ROW.added });

    fireEvent.click(screen.getByTestId("diff-source-copy-selection"));

    expect(harness.copyToClipboard).toHaveBeenCalledWith("const");
    await act(settleMicrotasks);
    expect(api.copied).toHaveBeenCalledWith("Copied");
  });

  it("reports a clipboard failure", async () => {
    harness.copyToClipboard.mockRejectedValueOnce(new Error("denied"));
    const { api } = await mountSurface();
    drag({ x: columnX(0), y: ROW.added }, { x: columnX(5), y: ROW.added });

    fireEvent.click(screen.getByTestId("diff-source-copy-selection"));
    await act(settleMicrotasks);

    expect(api.error).toHaveBeenCalledWith("Unable to copy");
  });

  it("copies the whole line under a right-click", async () => {
    await mountSurface();
    const copyLine = screen.getByTestId("diff-source-copy-line") as HTMLButtonElement;
    expect(copyLine.disabled).toBe(true);

    fireEvent.contextMenu(scroller(), { clientX: columnX(3), clientY: ROW.lastAdded });
    expect(copyLine.disabled).toBe(false);
    fireEvent.click(copyLine);

    expect(harness.copyToClipboard).toHaveBeenCalledWith("const c = 4;");
  });

  it("offers no line to copy for a right-click outside any line", async () => {
    await mountSurface();

    fireEvent.contextMenu(scroller(), { clientX: 300, clientY: 380 });

    expect((screen.getByTestId("diff-source-copy-line") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("diff-source-copy-line"));
    expect(harness.copyToClipboard).not.toHaveBeenCalled();
  });

  it("selects every source line with the keyboard shortcut or the menu", async () => {
    await mountSurface({ files: [fileA] });
    const everything = "@@ -1,2 +1,3 @@\nconst a = 1;\nconst b = 2;\nconst b = 3;\nconst c = 4;";

    fireEvent.keyDown(scroller(), { key: "a", ctrlKey: true });
    expect(copiedSelection()).toBe(everything);

    fireEvent.keyDown(scroller(), { key: "Escape" });
    expect(copiedSelection()).toBeNull();

    fireEvent.click(screen.getByTestId("diff-source-select-all"));
    expect(copiedSelection()).toBe(everything);
  });

  it("leaves select-all to a text field inside the surface", async () => {
    await mountSurface();
    const input = document.createElement("textarea");
    scroller().appendChild(input);

    fireEvent.keyDown(input, { key: "a", metaKey: true });

    expect(copiedSelection()).toBeNull();
    input.remove();
  });

  it("clears the selection on a plain click", async () => {
    await mountSurface();
    drag({ x: columnX(0), y: ROW.context }, { x: columnX(5), y: ROW.context });
    expect(copiedSelection()).toBe("const");

    drag({ x: columnX(2), y: ROW.added }, { x: columnX(2), y: ROW.added });

    expect(copiedSelection()).toBeNull();
  });

  it("ignores a secondary button and presses on a file header", async () => {
    await mountSurface();

    pointer("pointerdown", scroller(), {
      button: 2,
      pointerId: 1,
      clientX: 100,
      clientY: ROW.added,
    });
    pointer("pointermove", scroller(), { pointerId: 1, clientX: 200, clientY: ROW.added });
    expect(copiedSelection()).toBeNull();

    pointer("pointerdown", screen.getByTestId("diff-file-0-header"), {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: ROW.added,
    });
    pointer("pointermove", scroller(), { pointerId: 1, clientX: 200, clientY: ROW.added });
    expect(copiedSelection()).toBeNull();
  });

  it("abandons a drag when the pointer is cancelled", async () => {
    await mountSurface();

    pointer("pointerdown", scroller(), {
      button: 0,
      pointerId: 1,
      clientX: columnX(0),
      clientY: ROW.context,
    });
    pointer("pointercancel", scroller(), { pointerId: 1 });
    pointer("pointermove", scroller(), { pointerId: 1, clientX: columnX(5), clientY: ROW.context });

    expect(copiedSelection()).toBe("");
  });

  it("drops the selection when the files change underneath it", async () => {
    const { rerender } = await mountSurface();
    drag({ x: columnX(0), y: ROW.context }, { x: columnX(5), y: ROW.context });
    expect(copiedSelection()).toBe("const");

    rerender({ files: [diffFile("src/a.ts"), fileB] });

    expect(copiedSelection()).toBeNull();
  });

  it("selects within one side of a split diff", async () => {
    await mountSurface({
      displayPreferences: {
        layout: "split",
        wrapLines: false,
        codeFontSize: 12,
        monoFontFamily: "Test Mono",
      },
    });

    // The right column starts at half the viewport; its second row holds the added line.
    drag({ x: 400 + columnX(6), y: ROW.removed }, { x: 400 + columnX(11), y: ROW.removed });

    expect(copiedSelection()).toBe("b = 3");
  });

  it("prevents the browser's word selection on a double click outside review threads", async () => {
    await mountSurface();
    const content = mainCanvas().parentElement as HTMLElement;

    const single = new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1 });
    content.dispatchEvent(single);
    expect(single.defaultPrevented).toBe(false);

    const double = new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 2 });
    content.dispatchEvent(double);
    expect(double.defaultPrevented).toBe(true);
  });
});

describe("web diff surface review", () => {
  it("offers to comment on the hovered line and starts a comment there", async () => {
    const actions = reviewActions();
    await mountSurface({ mode: { kind: "working", reviewActions: actions } });
    expect(screen.queryByTestId("review-add")).toBeNull();

    pointer("pointermove", scroller(), { pointerId: 1, clientX: columnX(3), clientY: ROW.added });

    const add = screen.getByTestId("review-add");
    // Centred on the gutter's edge, vertically centred in the 18px row at y=84.
    expect(add.dataset.left).toBe("16");
    expect(add.dataset.top).toBe("82");
    fireEvent.click(add);
    expect(actions.onStartComment).toHaveBeenCalledWith(
      expect.objectContaining({ key: "src/a.ts:new:2" }),
    );
  });

  it("withdraws the affordance over a hunk header, on scroll, and without review actions", async () => {
    const actions = reviewActions();
    const { rerender } = await mountSurface({ mode: { kind: "working", reviewActions: actions } });

    pointer("pointermove", scroller(), { pointerId: 1, clientX: columnX(3), clientY: ROW.added });
    expect(screen.getByTestId("review-add")).toBeTruthy();
    pointer("pointermove", scroller(), { pointerId: 1, clientX: columnX(3), clientY: 40 });
    expect(screen.queryByTestId("review-add")).toBeNull();

    pointer("pointermove", scroller(), { pointerId: 1, clientX: columnX(3), clientY: ROW.added });
    pointer("pointermove", scroller(), { pointerId: 1, clientX: columnX(3), clientY: 390 });
    expect(screen.queryByTestId("review-add")).toBeNull();

    pointer("pointermove", scroller(), { pointerId: 1, clientX: columnX(3), clientY: ROW.added });
    fireEvent.scroll(scroller());
    expect(screen.queryByTestId("review-add")).toBeNull();

    rerender({ mode: { kind: "commit" }, collapseState: undefined });
    pointer("pointermove", scroller(), { pointerId: 1, clientX: columnX(3), clientY: ROW.added });
    expect(screen.queryByTestId("review-add")).toBeNull();
  });

  it("starts a comment from a touch tap on a line", async () => {
    const actions = reviewActions();
    await mountSurface({ mode: { kind: "working", reviewActions: actions } });
    const point = { pointerId: 1, pointerType: "touch", clientX: columnX(3), clientY: ROW.removed };

    pointer("pointerdown", scroller(), { ...point, button: 0 });
    pointer("pointerup", scroller(), point);

    expect(actions.onStartComment).toHaveBeenCalledWith(
      expect.objectContaining({ key: "src/a.ts:old:2" }),
    );
    expect(copiedSelection()).toBeNull();
  });

  it("does not start a comment from a mouse click or a touch drag", async () => {
    const actions = reviewActions();
    await mountSurface({ mode: { kind: "working", reviewActions: actions } });

    drag({ x: columnX(3), y: ROW.removed }, { x: columnX(3), y: ROW.removed });
    pointer("pointerdown", scroller(), {
      button: 0,
      pointerId: 1,
      pointerType: "touch",
      clientX: columnX(0),
      clientY: ROW.removed,
    });
    pointer("pointerup", scroller(), {
      pointerId: 1,
      pointerType: "touch",
      clientX: columnX(9),
      clientY: ROW.added,
    });

    expect(actions.onStartComment).not.toHaveBeenCalled();
  });

  it("lays a comment thread under its line and makes room for it", async () => {
    const actions = reviewActions({
      commentsByTarget: new Map([
        ["src/a.ts:new:2", [{ id: "c1", body: "Why 3?" }]],
      ]) as unknown as InlineReviewActions["commentsByTarget"],
    });
    await mountSurface({ mode: { kind: "working", reviewActions: actions } });

    const thread = screen.getByTestId("review-thread");
    expect(thread.dataset.target).toBe("src/a.ts:new:2");
    expect(thread.dataset.width).toBe("800");
    expect(thread.dataset.pinned).toBe("true");
    const frame = thread.parentElement as HTMLElement;
    // Directly under the 18px text of the row that starts at y=84.
    expect(frame.style.top).toBe("102px");
    expect(frame.style.height).toBe(`${thread.dataset.height}px`);
    // The second file moved down by the thread's height.
    expect(fileSection(1).style.top).toBe(`${SECOND_FILE_TOP + Number(thread.dataset.height)}px`);
    // A press inside the thread never starts a text selection in the diff behind it.
    pointer("pointerdown", thread, { button: 0, pointerId: 1, clientX: 100, clientY: 110 });
    pointer("pointermove", scroller(), { pointerId: 1, clientX: 200, clientY: ROW.context });
    expect(copiedSelection()).toBeNull();
  });

  it("opens an editor thread for the line being commented on", async () => {
    const target = { key: "src/a.ts:new:3", filePath: "src/a.ts", side: "new", lineNumber: 3 };
    const actions = reviewActions({
      editor: { target, commentId: null, body: "" } as unknown as InlineReviewActions["editor"],
    });
    await mountSurface({ mode: { kind: "working", reviewActions: actions } });

    expect(screen.getByTestId("review-thread").dataset.target).toBe("src/a.ts:new:3");
  });
});

describe("web diff surface active header", () => {
  it("repaints the sticky header as active while the pointer is over it", async () => {
    await mountSurface();
    const sticky = screen.getByTestId("git-diff-sticky-header-0") as HTMLCanvasElement;
    const before = contexts.get(sticky)?.texts.length ?? 0;

    pointer("pointermove", screen.getByTestId("diff-file-0-header"), {
      pointerId: 1,
      clientX: 100,
      clientY: 10,
    });
    const hovered = contexts.get(sticky)?.texts.length ?? 0;
    expect(hovered).toBeGreaterThan(before);

    // Moving within the same header changes nothing; leaving repaints it idle.
    pointer("pointermove", screen.getByTestId("diff-file-0-header"), {
      pointerId: 1,
      clientX: 120,
      clientY: 10,
    });
    expect(contexts.get(sticky)?.texts.length).toBe(hovered);
    pointer("pointerout", scroller());
    expect(contexts.get(sticky)?.texts.length).toBeGreaterThan(hovered);
  });
});

describe("web diff surface canvas window", () => {
  function tallFile(): ParsedDiffFile {
    return {
      path: "src/tall.ts",
      isNew: true,
      isDeleted: false,
      additions: 200,
      deletions: 0,
      hunks: [
        {
          oldStart: 0,
          oldCount: 0,
          newStart: 1,
          newCount: 200,
          lines: Array.from({ length: 200 }, (_, index) => ({
            type: "add" as const,
            content: `line ${index + 1}`,
          })),
        },
      ],
    };
  }

  it("keeps a canvas three viewports tall and recentres it as the document scrolls", async () => {
    await mountSurface({ files: [tallFile()] });
    const canvas = mainCanvas();
    expect(canvas.style.height).toBe("1200px");
    expect(canvas.style.top).toBe("0px");
    expect(paintedText()).toContain("line 1");
    expect(paintedText()).not.toContain("line 150");

    // Inside the painted window: no repaint.
    const painted = paintedText().length;
    scroller().scrollTop = 100;
    fireEvent.scroll(scroller());
    flushFrames();
    expect(paintedText().length).toBe(painted);

    // Past the safe inset: the canvas moves and reuses the pixels still in view.
    scroller().scrollTop = 700;
    fireEvent.scroll(scroller());
    flushFrames();
    expect(canvas.style.top).toBe("300px");
    expect(contexts.get(canvas)?.drawImages).toHaveLength(1);

    // Scrolling back up shifts the retained pixels the other way.
    scroller().scrollTop = 100;
    fireEvent.scroll(scroller());
    flushFrames();
    expect(canvas.style.top).toBe("0px");
    expect(contexts.get(canvas)?.drawImages).toHaveLength(2);

    // A jump farther than the canvas is tall has nothing to reuse and repaints it all.
    scroller().scrollTop = 2400;
    fireEvent.scroll(scroller());
    flushFrames();
    expect(canvas.style.top).toBe("2000px");
    expect(paintedText()).toContain("line 150");
    expect(contexts.get(canvas)?.drawImages).toHaveLength(2);
  });

  it("paints newly materialized rows inside a file without committing a React render", async () => {
    await mountSurface({ files: [tallFile()] });
    const stats = { commits: 0 };
    Object.assign(window, { __PASEO_DIFF_REACT_STATS__: stats });
    try {
      for (const top of [800, 1600, 2400]) {
        scroller().scrollTop = top;
        fireEvent.scroll(scroller());
        flushFrames();
      }
      expect(paintedText()).toContain("line 150");
      expect(stats.commits).toBe(0);
    } finally {
      Reflect.deleteProperty(window, "__PASEO_DIFF_REACT_STATS__");
    }
  });

  it("waits for a pointer-driven resize to end before relaying out", async () => {
    await mountSurface();
    const canvas = mainCanvas();

    pointer("pointerdown", window, { pointerId: 9 });
    resize({ width: 600, height: 400 });
    flushFrames();
    expect(canvas.style.width).toBe("800px");

    pointer("pointerup", window, { pointerId: 9 });
    flushFrames();
    flushFrames();
    expect(canvas.style.width).toBe("600px");
  });

  it("adopts a settled resize without a pointer", async () => {
    await mountSurface();

    resize({ width: 640, height: 400 });
    flushFrames();

    expect(mainCanvas().style.width).toBe("640px");
  });
});

describe("web diff surface edge paths", () => {
  it("counts committed renders while the diff profiler listens", async () => {
    const stats = { commits: 0 };
    Object.assign(window, { __PASEO_DIFF_REACT_STATS__: stats });
    try {
      await mountSurface();
      expect(stats.commits).toBeGreaterThan(0);
    } finally {
      Reflect.deleteProperty(window, "__PASEO_DIFF_REACT_STATS__");
    }
  });

  it("lays out headers without painting when the browser has no 2D canvas", async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);

    await mountSurface();

    expect(screen.getByTestId("diff-file-0-header")).toBeTruthy();
    expect(contexts.size).toBe(0);
  });

  it("ignores empty resize reports and pointer releases outside a resize", async () => {
    await mountSurface();

    act(() => {
      for (const callback of resizeCallbacks) callback([], {} as unknown as ResizeObserver);
    });
    pointer("pointerup", window, { pointerId: 4 });
    flushFrames();

    expect(mainCanvas().style.width).toBe("800px");
  });

  it("shows a code font that already loaded without waiting for it again", async () => {
    const { rerender, props } = await mountSurface();
    // The new size starts loading and the document waits for it.
    rerender({ displayPreferences: { ...props.displayPreferences, codeFontSize: 14 } });
    expect(screen.queryByTestId("diff-file-0-header")).toBeNull();

    rerender({ displayPreferences: props.displayPreferences });

    expect(screen.getByTestId("diff-file-0-header")).toBeTruthy();
  });

  it("drops the active header highlight when the document scrolls", async () => {
    await mountSurface();
    const sticky = screen.getByTestId("git-diff-sticky-header-0") as HTMLCanvasElement;
    pointer("pointermove", screen.getByTestId("diff-file-0-header"), {
      pointerId: 1,
      clientX: 100,
      clientY: 10,
    });
    const hovered = contexts.get(sticky)?.texts.length ?? 0;

    scroller().scrollTop = 5;
    fireEvent.scroll(scroller());
    flushFrames();

    expect(contexts.get(sticky)?.texts.length).toBeGreaterThan(hovered);
  });

  it("does nothing with scrolls and presses that arrive before the fonts load", () => {
    render(<Harness props={surfaceProps()} api={toastApi()} />);
    resize(VIEWPORT);
    flushFrames();

    scroller().scrollTop = 40;
    fireEvent.scroll(scroller());
    drag({ x: columnX(0), y: ROW.context }, { x: columnX(5), y: ROW.added });
    flushFrames();

    expect(paintedText()).toEqual([]);
    expect(copiedSelection()).toBeNull();
  });

  it("starts no selection from a press below the last line", async () => {
    await mountSurface();

    drag({ x: 300, y: 380 }, { x: columnX(4), y: ROW.context });

    expect(copiedSelection()).toBeNull();
  });

  it("keeps a right-click on a file header from targeting the line behind it", async () => {
    await mountSurface();

    fireEvent.contextMenu(screen.getByTestId("diff-file-0-header"), {
      clientX: columnX(3),
      clientY: 10,
    });

    expect((screen.getByTestId("diff-source-copy-line") as HTMLButtonElement).disabled).toBe(true);
  });

  it("lays a split-diff thread only under the commented side", async () => {
    const actions = reviewActions({
      commentsByTarget: new Map([
        ["src/a.ts:new:2", [{ id: "c1", body: "Why 3?" }]],
      ]) as unknown as InlineReviewActions["commentsByTarget"],
    });
    await mountSurface({
      displayPreferences: {
        layout: "split",
        wrapLines: false,
        codeFontSize: 12,
        monoFontFamily: "Test Mono",
      },
      mode: { kind: "working", reviewActions: actions },
    });

    const threads = screen.getAllByTestId("review-thread");
    expect(threads).toHaveLength(1);
    expect(threads[0]?.dataset.target).toBe("src/a.ts:new:2");
    expect(Number(threads[0]?.dataset.width)).toBe(400);
  });
});
