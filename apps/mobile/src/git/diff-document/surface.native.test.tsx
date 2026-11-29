// @vitest-environment jsdom
import React, { type CSSProperties, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParsedDiffFile } from "@ait/protocol/messages";
import "@/i18n/i18next";
import type { SharedValue } from "react-native-reanimated";
import type { InlineReviewActions } from "@/review";
import type { DiffHorizontalOffsets } from "./horizontal-offsets";
import { HorizontalScroll } from "./horizontal-scroll.native";
import { DiffSurface } from "./surface.native";
import type { DiffFileSection, DiffPalette, DiffSurfaceProps } from "./types";

interface Reaction {
  prepare: () => unknown;
  react: (value: unknown, previous: unknown) => void;
  previous: unknown;
}

interface ScrollProps {
  testID?: string;
  onScroll?: (event: unknown) => void;
  onLayout?: (event: unknown) => void;
  onTouchStart?: () => void;
  onTouchEnd?: () => void;
  onTouchCancel?: () => void;
  onScrollEndDrag?: (event: unknown) => void;
  onMomentumScrollEnd?: (event: unknown) => void;
  waitFor?: unknown;
}

const harness = vi.hoisted(() => ({
  reactions: new Map<string, unknown>(),
  layout: null as unknown,
  verticalScroll: null as unknown,
  horizontalScrolls: new Map<string, unknown>(),
  scrollTo: vi.fn((_target: { x?: number; y?: number; animated: boolean }) => undefined),
  slabs: [] as Array<Record<string, unknown>>,
  headers: [] as Array<Record<string, unknown>>,
  disposedStores: [] as unknown[],
  horizontalScrollContext: null as unknown,
  closeGestureRef: null as unknown,
}));

vi.mock("react-native", async () => {
  const { forwardRef, useImperativeHandle } = await import("react");
  const flatten = (style: unknown): CSSProperties =>
    Array.isArray(style)
      ? Object.assign({}, ...style.map(flatten))
      : ((style as CSSProperties | null | undefined) ?? {});
  const View = ({
    children,
    style,
    testID,
    onLayout,
    onTouchStart,
    onTouchMove,
    onTouchEnd,
  }: {
    children?: ReactNode;
    style?: unknown;
    testID?: string;
    onLayout?: (event: unknown) => void;
    onTouchStart?: (event: unknown) => void;
    onTouchMove?: (event: unknown) => void;
    onTouchEnd?: (event: unknown) => void;
  }) => {
    if (onLayout) harness.layout = onLayout;
    return (
      <div
        data-testid={testID}
        style={flatten(style)}
        ref={(node) => {
          if (node) Object.assign(node, { touch: { onTouchStart, onTouchMove, onTouchEnd } });
        }}
      >
        {children}
      </div>
    );
  };
  const ScrollView = forwardRef(function ScrollView(
    props: ScrollProps & { children?: ReactNode; style?: unknown; contentContainerStyle?: unknown },
    ref,
  ) {
    useImperativeHandle(ref, () => ({ scrollTo: harness.scrollTo }));
    harness.verticalScroll = props;
    return (
      <div data-testid={props.testID} style={flatten(props.style)}>
        <div data-testid="scroll-content" style={flatten(props.contentContainerStyle)}>
          {props.children}
        </div>
      </div>
    );
  });
  return {
    View,
    ScrollView,
    StyleSheet: {
      absoluteFill: { position: "absolute", inset: 0 },
      create: <T,>(styles: T) => styles,
    },
  };
});
vi.mock("react-native-gesture-handler", async () => {
  const { forwardRef, useImperativeHandle } = await import("react");
  return {
    ScrollView: forwardRef(function HorizontalScrollView(
      props: ScrollProps & { children?: ReactNode; contentContainerStyle?: CSSProperties },
      ref,
    ) {
      useImperativeHandle(ref, () => ({ scrollTo: harness.scrollTo }));
      const width = String(props.contentContainerStyle?.width);
      harness.horizontalScrolls.set(width, props);
      return <div data-testid="horizontal-scroll" data-content-width={width} />;
    }),
  };
});
vi.mock("react-native-reanimated", async () => {
  const { useEffect, useId, useRef } = await import("react");
  const View = ({ children, style }: { children?: ReactNode; style?: unknown }) => {
    const flat = Object.assign({}, ...[style].flat(2)) as CSSProperties & {
      transform?: Array<{ translateY: number }>;
    };
    const { transform, ...rest } = flat;
    return (
      <div data-animated="true" data-translate-y={transform?.[0]?.translateY} style={rest}>
        {children}
      </div>
    );
  };
  return {
    default: { View },
    createAnimatedComponent: <T,>(component: T) => component,
    useSharedValue: <T,>(initial: T) => useRef({ value: initial }).current,
    useAnimatedStyle: <T,>(factory: () => T) => factory(),
    useDerivedValue: <T,>(factory: () => T) => ({ value: factory() }),
    useAnimatedScrollHandler: (
      handler: ((event: unknown) => void) | { onScroll: (event: unknown) => void },
    ) => (typeof handler === "function" ? handler : handler.onScroll),
    useAnimatedReaction: (
      prepare: () => unknown,
      react: (value: unknown, previous: unknown) => void,
    ) => {
      const id = useId();
      const reaction = (harness.reactions.get(id) as Reaction | undefined) ?? {
        prepare,
        react,
        previous: null,
      };
      reaction.prepare = prepare;
      reaction.react = react;
      harness.reactions.set(id, reaction);
      useEffect(() => () => void harness.reactions.delete(id), [id]);
    },
  };
});
vi.mock("react-native-worklets", () => ({
  scheduleOnRN: <Args extends unknown[]>(callback: (...args: Args) => void, ...args: Args) =>
    callback(...args),
}));
vi.mock("@shopify/react-native-skia", () => ({
  Canvas: ({ children }: { children?: ReactNode }) => <div data-testid="canvas">{children}</div>,
  Group: ({
    children,
    transform,
  }: {
    children?: ReactNode;
    transform: { value: Array<{ translateX: number }> };
  }) => <div data-translate-x={transform.value[0]?.translateX}>{children}</div>,
  Picture: ({ picture }: { picture: { name: string } }) => <span data-picture={picture.name} />,
}));
vi.mock("./paint.native", () => ({
  createNativePaints: (palette: unknown) => ({ palette }),
  recordNativeHeaderPicture: (input: Record<string, unknown>) => {
    harness.headers.push(input);
    return { name: `header:${(input.file as DiffFileSection).path}` };
  },
  recordNativeSlabPictures: (input: Record<string, unknown>) => {
    harness.slabs.push(input);
    return {
      fixed: { name: "fixed" },
      gutter: { name: "gutter" },
      content: { unified: { name: "unified" }, left: { name: "left" }, right: { name: "right" } },
    };
  },
}));
vi.mock("./text.native", () => ({
  createNativeTextMeasurer: () => ({ measure: (text: string) => text.length * 8 }),
  createNativeTextLayoutStore: (input: unknown) => ({ input }),
  createNativeHeaderTextLayout: (input: unknown) => ({ input }),
  prepareNativeTextLayout: (store: unknown, _model: unknown, window: unknown) => ({
    store,
    window,
  }),
  disposeNativeTextLayout: (store: unknown) => harness.disposedStores.push(store),
}));
vi.mock("@/keyboard/shift", () => ({ useKeyboardShift: () => ({ shift: { value: 24 } }) }));
vi.mock("@/contexts/horizontal-scroll-context", () => ({
  useHorizontalScrollOptional: () => harness.horizontalScrollContext,
}));
vi.mock("@/mobile-panels/gestures", () => ({
  useFileExplorerCloseGestureRef: () => harness.closeGestureRef,
}));
vi.mock("@/review", async () => {
  const { isInlineReviewEditorForTarget } = await import("@/review/geometry");
  return {
    isInlineReviewEditorForTarget,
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
    canvasRendered,
    onToggleFile,
    onActiveChange,
  }: {
    file: DiffFileSection;
    canvasRendered: boolean;
    onToggleFile: (path: string) => void;
    onActiveChange: (active: boolean) => void;
  }) => (
    <button
      data-testid={`diff-file-${file.fileIndex}-header`}
      data-canvas-rendered={String(canvasRendered)}
      onClick={() => onToggleFile(file.path)}
      onMouseDown={() => onActiveChange(true)}
      onMouseUp={() => onActiveChange(false)}
    />
  ),
}));

const VIEWPORT = { width: 400, height: 600 };
// 12px code font: 30px file header, then 18px rows; row 0 of a hunk is its header.
const SECOND_FILE_TOP = 121;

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

const palette = {
  surface: "rgb(1, 2, 3)",
  headerSurface: "rgb(10, 10, 10)",
  headerActiveSurface: "rgb(20, 20, 20)",
  syntax: {},
} as unknown as DiffPalette;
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
      monoFontFamily: "Menlo",
    },
    mode: { kind: "working" },
    collapseState: { paths: [], onChange: vi.fn() },
    palette,
    headerTypography: { family: "system-ui", size: 14, statSize: 12 },
    collapsedFilePaths: new Set<string>(),
    onToggleFile: vi.fn(),
    selectedPath: null,
    onSelectPath: vi.fn(),
    ...overrides,
  } as DiffSurfaceProps;
}

function measure(size: { width: number; height: number }) {
  act(() =>
    (harness.layout as (event: unknown) => void)({
      nativeEvent: { layout: { x: 0, y: 0, ...size } },
    }),
  );
}

/** Reanimated runs reactions on the UI thread; here they run when a test asks. */
function runReactions() {
  act(() => {
    for (const reaction of harness.reactions.values() as IterableIterator<Reaction>) {
      const value = reaction.prepare();
      reaction.react(value, reaction.previous);
      reaction.previous = value;
    }
  });
}

function scrollTo(y: number) {
  act(() => (harness.verticalScroll as ScrollProps).onScroll?.({ contentOffset: { y } }));
  runReactions();
}

function mountSurface(overrides: Partial<DiffSurfaceProps> = {}) {
  const props = surfaceProps(overrides);
  const view = render(<DiffSurface {...props} />);
  measure(VIEWPORT);
  runReactions();
  return {
    props,
    rerender: (next: Partial<DiffSurfaceProps>) =>
      view.rerender(<DiffSurface {...({ ...props, ...next } as DiffSurfaceProps)} />),
    unmount: view.unmount,
  };
}

function headerFrame(fileIndex: number): HTMLElement {
  const frame = screen.getByTestId(`diff-file-${fileIndex}-header`).parentElement;
  if (!frame) throw new Error(`file ${fileIndex} has no header frame`);
  return frame;
}

function touch(body: HTMLElement) {
  const handlers = (body as unknown as { touch: Record<string, (event: unknown) => void> }).touch;
  const event = (pageX: number, pageY: number, locationX = pageX, locationY = pageY) => ({
    nativeEvent: { pageX, pageY, locationX, locationY },
  });
  return {
    start: (x: number, y: number) => act(() => handlers.onTouchStart(event(x, y))),
    move: (x: number, y: number) => act(() => handlers.onTouchMove(event(x, y))),
    end: (x: number, y: number) => act(() => handlers.onTouchEnd(event(x, y, x, y))),
  };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  harness.reactions.clear();
  harness.horizontalScrolls.clear();
  harness.slabs = [];
  harness.headers = [];
  harness.disposedStores = [];
  harness.horizontalScrollContext = null;
  harness.closeGestureRef = null;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("native diff surface layout", () => {
  it("draws nothing until its viewport has been measured", () => {
    render(<DiffSurface {...surfaceProps()} />);

    expect(screen.queryByTestId("diff-file-0-header")).toBeNull();
    expect(harness.slabs).toEqual([]);
  });

  it("stacks a header and body per file and records a canvas slab for each", () => {
    mountSurface();

    expect(headerFrame(0).style.top).toBe("0px");
    expect(headerFrame(0).style.height).toBe("30px");
    expect(headerFrame(0).style.width).toBe("400px");
    expect(headerFrame(1).style.top).toBe(`${SECOND_FILE_TOP}px`);
    expect(screen.getByTestId("diff-file-0-header").dataset.canvasRendered).toBe("true");
    expect(screen.getByTestId("diff-file-0-body").style.top).toBe("30px");
    expect(screen.getByTestId("diff-file-0-body").style.height).toBe("91px");

    expect(screen.getByTestId("git-diff-canvas-src/a.ts:0").style.top).toBe("30px");
    expect(screen.getByTestId("git-diff-canvas-src/b.ts:0").style.top).toBe("151px");
    expect(harness.slabs.at(-1)).toMatchObject({
      fileIndex: 1,
      top: 151,
      height: 91,
      viewportWidth: 400,
    });
    expect(harness.headers.map((header) => header.viewportWidth)).toEqual([400, 400]);
  });

  it("fills the viewport and keeps room for floating controls below a short diff", () => {
    mountSurface({ contentInsetBottom: 48 });

    expect(screen.getByTestId("scroll-content").style.minHeight).toBe("648px");
    expect(
      (screen.getByTestId("git-diff-scroll").parentElement as HTMLElement).style.background,
    ).toContain("rgb(1, 2, 3)");
  });

  it("leaves space for the keyboard under the content", () => {
    mountSurface();

    const spacer = screen.getByTestId("scroll-content").lastElementChild as HTMLElement;
    expect(spacer.style.height).toBe("24px");
  });

  it("falls back to the system monospace font when none is configured", () => {
    const { unmount } = mountSurface({
      displayPreferences: {
        layout: "unified",
        wrapLines: false,
        codeFontSize: 12,
        monoFontFamily: " ",
      },
    });

    unmount();
    expect(harness.disposedStores.at(-1)).toMatchObject({
      input: { configuredFamily: "monospace", fontSize: 12, lineHeight: 18 },
    });
  });

  it("clips unified code past the gutter and offsets it by the file's horizontal scroll", () => {
    mountSurface();
    const slab = screen.getByTestId("git-diff-canvas-src/a.ts:0");
    const clip = slab.querySelector("[data-picture='unified']")?.closest("[style]") as HTMLElement;

    // 28px gutter + 8px padding.
    expect(clip.style.left).toBe("36px");
    expect(clip.style.width).toBe("364px");
    expect(slab.querySelector("[data-translate-x]")?.getAttribute("data-translate-x")).toBe("-36");
    expect(slab.querySelector("[data-picture='left']")).toBeNull();
  });

  it("clips each side of a split diff to its own half", () => {
    mountSurface({
      displayPreferences: {
        layout: "split",
        wrapLines: false,
        codeFontSize: 12,
        monoFontFamily: "Menlo",
      },
    });
    const slab = screen.getByTestId("git-diff-canvas-src/a.ts:0");
    const clipOf = (name: string) =>
      slab.querySelector(`[data-picture='${name}']`)?.closest("[style]") as HTMLElement;

    expect(clipOf("left").style.left).toBe("36px");
    expect(clipOf("left").style.width).toBe("164px");
    expect(clipOf("right").style.left).toBe("236px");
    expect(clipOf("right").style.width).toBe("164px");
  });

  it("omits the horizontal scroller for collapsed files and wrapped lines", () => {
    const { rerender } = mountSurface({ collapsedFilePaths: new Set(["src/b.ts"]) });

    expect(
      screen.getByTestId("diff-file-0-body").querySelector("[data-testid='horizontal-scroll']"),
    ).not.toBeNull();
    expect(
      screen.getByTestId("diff-file-1-body").querySelector("[data-testid='horizontal-scroll']"),
    ).toBeNull();

    rerender({
      displayPreferences: {
        layout: "unified",
        wrapLines: true,
        codeFontSize: 12,
        monoFontFamily: "Menlo",
      },
    });
    expect(screen.queryByTestId("horizontal-scroll")).toBeNull();
  });

  it("tints a header while it is pressed and toggles its file", () => {
    const { props } = mountSurface();

    expect(headerFrame(0).style.backgroundColor).toBe("rgb(10, 10, 10)");
    fireEvent.mouseDown(screen.getByTestId("diff-file-0-header"));
    expect(headerFrame(0).style.backgroundColor).toBe("rgb(20, 20, 20)");
    fireEvent.mouseUp(screen.getByTestId("diff-file-0-header"));
    expect(headerFrame(0).style.backgroundColor).toBe("rgb(10, 10, 10)");

    fireEvent.click(screen.getByTestId("diff-file-1-header"));
    expect(props.onToggleFile).toHaveBeenCalledWith("src/b.ts");
  });
});

describe("native diff surface scrolling", () => {
  it("pins a file's header to the top while its body scrolls underneath", () => {
    const { rerender } = mountSurface();
    expect(headerFrame(0).dataset.translateY).toBe("0");

    scrollTo(50);
    rerender({ selectedPath: "src/a.ts" });
    expect(headerFrame(0).dataset.translateY).toBe("50");
    expect(headerFrame(1).dataset.translateY).toBe("0");

    // The header stops at the bottom of its own file instead of covering the next one.
    scrollTo(200);
    rerender({ selectedPath: null });
    expect(headerFrame(0).dataset.translateY).toBe("91");
    expect(headerFrame(1).dataset.translateY).toBe(`${200 - SECOND_FILE_TOP}`);
  });

  it("scrolls to a requested file once, expanding it first", () => {
    const mode = { kind: "working" as const, focusPath: "src/b.ts", focusRequestId: 1 };
    const { props, rerender } = mountSurface({ mode, collapsedFilePaths: new Set(["src/b.ts"]) });

    expect(props.onToggleFile).toHaveBeenCalledWith("src/b.ts");
    expect(harness.scrollTo).toHaveBeenCalledWith({ y: SECOND_FILE_TOP, animated: false });

    harness.scrollTo.mockClear();
    rerender({ mode: { ...mode }, collapsedFilePaths: new Set(["src/b.ts"]) });
    expect(harness.scrollTo).not.toHaveBeenCalledWith({ y: SECOND_FILE_TOP, animated: false });

    rerender({ mode: { ...mode, focusRequestId: 2 }, collapsedFilePaths: new Set<string>() });
    expect(harness.scrollTo).toHaveBeenCalledWith({ y: SECOND_FILE_TOP, animated: false });
  });

  it("mounts only the slabs near the viewport of a long file", () => {
    const tall: ParsedDiffFile = {
      path: "src/tall.ts",
      isNew: true,
      isDeleted: false,
      additions: 300,
      deletions: 0,
      hunks: [
        {
          oldStart: 0,
          oldCount: 0,
          newStart: 1,
          newCount: 300,
          lines: Array.from({ length: 300 }, (_, index) => ({
            type: "add" as const,
            content: `line ${index + 1}`,
          })),
        },
      ],
    };
    mountSurface({ files: [tall] });

    // Slabs are 768px tall: the first two cover the 600px viewport and half a screen beyond.
    expect(screen.getByTestId("git-diff-canvas-src/tall.ts:0")).toBeTruthy();
    expect(screen.getByTestId("git-diff-canvas-src/tall.ts:1")).toBeTruthy();
    expect(screen.queryByTestId("git-diff-canvas-src/tall.ts:3")).toBeNull();

    scrollTo(3000);

    expect(screen.queryByTestId("git-diff-canvas-src/tall.ts:0")).toBeNull();
    expect(screen.getByTestId("git-diff-canvas-src/tall.ts:3")).toBeTruthy();
    expect(screen.getByTestId("git-diff-canvas-src/tall.ts:3").style.top).toBe(`${30 + 3 * 768}px`);
  });
});

describe("native diff surface review", () => {
  it("starts a comment on the line that was tapped", () => {
    const actions = reviewActions();
    mountSurface({ mode: { kind: "working", reviewActions: actions } });
    const body = touch(screen.getByTestId("diff-file-0-body"));

    // Body-relative: the added line "const b = 3;" is the fourth 18px row.
    body.start(100, 60);
    body.end(100, 60);

    expect(actions.onStartComment).toHaveBeenCalledWith(
      expect.objectContaining({ key: "src/a.ts:new:2" }),
    );
  });

  it("ignores a drag, a long hold, a tap on a hunk header, and taps without review actions", () => {
    const actions = reviewActions();
    const { rerender } = mountSurface({ mode: { kind: "working", reviewActions: actions } });
    const body = touch(screen.getByTestId("diff-file-0-body"));
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);

    body.start(100, 60);
    body.move(100, 80);
    body.end(100, 80);

    body.start(100, 60);
    body.move(103, 62);
    now.mockReturnValue(1_600);
    body.end(100, 60);

    body.start(100, 5);
    body.end(100, 5);

    // An end without a start is a touch that began elsewhere.
    body.end(100, 60);
    expect(actions.onStartComment).not.toHaveBeenCalled();

    rerender({ mode: { kind: "commit" }, collapseState: undefined });
    const commitBody = touch(screen.getByTestId("diff-file-0-body"));
    commitBody.start(100, 60);
    commitBody.end(100, 60);
    expect(actions.onStartComment).not.toHaveBeenCalled();
  });

  it("lays a comment thread under its line", () => {
    const actions = reviewActions({
      commentsByTarget: new Map([
        ["src/a.ts:new:2", [{ id: "c1", body: "Why 3?" }]],
      ]) as unknown as InlineReviewActions["commentsByTarget"],
    });
    mountSurface({ mode: { kind: "working", reviewActions: actions } });

    const thread = screen.getByTestId("review-thread");
    expect(thread.dataset.target).toBe("src/a.ts:new:2");
    expect(thread.dataset.width).toBe("400");
    expect(thread.dataset.pinned).toBe("true");
    const frame = thread.parentElement as HTMLElement;
    expect(frame.style.top).toBe("102px");
    expect(frame.style.height).toBe(`${thread.dataset.height}px`);
    expect(headerFrame(1).style.top).toBe(`${SECOND_FILE_TOP + Number(thread.dataset.height)}px`);
  });

  it("shows an editor thread in its own column of a split diff", () => {
    const target = { key: "src/a.ts:new:3", filePath: "src/a.ts", side: "new", lineNumber: 3 };
    const actions = reviewActions({
      editor: { target, commentId: null, body: "" } as unknown as InlineReviewActions["editor"],
    });
    mountSurface({
      mode: { kind: "working", reviewActions: actions },
      displayPreferences: {
        layout: "split",
        wrapLines: true,
        codeFontSize: 12,
        monoFontFamily: "Menlo",
      },
    });

    const thread = screen.getByTestId("review-thread");
    expect(thread.dataset.width).toBe("200");
    expect(thread.dataset.pinned).toBe("false");
    expect((thread.parentElement as HTMLElement).style.left).toBe("200px");
  });
});

describe("native horizontal scroll", () => {
  function section(overrides: Partial<DiffFileSection> = {}): DiffFileSection {
    return {
      file: fileA,
      fileIndex: 0,
      path: "src/a.ts",
      top: 0,
      headerHeight: 30,
      bodyTop: 30,
      bodyHeight: 90,
      bottom: 120,
      gutterWidth: 28,
      contentWidth: 900,
      rowStart: 0,
      rowEnd: 5,
      isCollapsed: false,
      ...overrides,
    };
  }

  function horizontalContext() {
    return {
      registerScrollOffset: vi.fn(),
      unregisterScrollOffset: vi.fn(),
      beginHorizontalGesture: vi.fn(),
      endHorizontalGesture: vi.fn(),
    };
  }

  /** A plain holder in place of Reanimated's shared value, which the mock reads the same way. */
  function sharedOffsets(value: DiffHorizontalOffsets) {
    return { value } as unknown as SharedValue<DiffHorizontalOffsets>;
  }

  function scrollProps(): ScrollProps {
    return harness.horizontalScrolls.get("900") as ScrollProps;
  }

  it("restores the file's retained offset and records where the user scrolls it", () => {
    const offsets = sharedOffsets({ "src/a.ts": 120 });
    render(<HorizontalScroll file={section()} offsets={offsets} />);

    expect(screen.getByTestId("horizontal-scroll").dataset.contentWidth).toBe("900");
    expect(harness.scrollTo).toHaveBeenCalledWith({ x: 120, animated: false });

    act(() => scrollProps().onScroll?.({ contentOffset: { x: 260 } }));
    expect(offsets.value).toEqual({ "src/a.ts": 260 });
  });

  it("works without a surrounding horizontal-scroll coordinator", () => {
    const offsets = sharedOffsets({});
    render(<HorizontalScroll file={section()} offsets={offsets} />);

    act(() => {
      scrollProps().onTouchStart?.();
      scrollProps().onTouchEnd?.();
      scrollProps().onMomentumScrollEnd?.({ nativeEvent: { contentOffset: { x: 40 } } });
    });

    expect(harness.scrollTo).toHaveBeenCalledWith({ x: 0, animated: false });
  });

  it("reports its offset and gestures so the panel swipe can stand down", () => {
    const context = horizontalContext();
    harness.horizontalScrollContext = context;
    const offsets = sharedOffsets({ "src/a.ts": 80 });
    const { unmount } = render(<HorizontalScroll file={section()} offsets={offsets} />);
    expect(context.registerScrollOffset).toHaveBeenCalledWith(expect.any(String), 80);
    const scrollId = context.registerScrollOffset.mock.calls[0][0] as string;

    act(() => scrollProps().onTouchStart?.());
    expect(context.beginHorizontalGesture).toHaveBeenCalledWith(80);
    act(() => scrollProps().onTouchEnd?.());
    act(() => scrollProps().onTouchCancel?.());
    expect(context.endHorizontalGesture).toHaveBeenCalledTimes(2);

    act(() => scrollProps().onScrollEndDrag?.({ nativeEvent: { contentOffset: { x: 0 } } }));
    expect(context.registerScrollOffset).toHaveBeenLastCalledWith(scrollId, 0);

    unmount();
    expect(context.unregisterScrollOffset).toHaveBeenCalledWith(scrollId);
  });

  it("yields to the panel's close gesture only while resting at the left edge", () => {
    const closeGestureRef = { current: { id: "close-gesture" } };
    harness.closeGestureRef = closeGestureRef;
    harness.horizontalScrollContext = horizontalContext();
    const offsets = sharedOffsets({});
    render(<HorizontalScroll file={section()} offsets={offsets} />);
    expect(scrollProps().waitFor).toBe(closeGestureRef);

    act(() => scrollProps().onMomentumScrollEnd?.({ nativeEvent: { contentOffset: { x: 64 } } }));
    expect(scrollProps().waitFor).toBeUndefined();

    act(() => scrollProps().onScrollEndDrag?.({ nativeEvent: { contentOffset: { x: 1 } } }));
    expect(scrollProps().waitFor).toBe(closeGestureRef);
  });
});
