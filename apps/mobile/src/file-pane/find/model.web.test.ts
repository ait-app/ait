// @vitest-environment jsdom
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileFindModel } from "./model.web";

interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
  height: number;
}

let view: EditorView | null = null;
let frames: FrameRequestCallback[] = [];
let resizeObservers: Array<{ callback: () => void; observed: Element[]; disconnected: boolean }> =
  [];

function mount(doc: string, model: FileFindModel, readOnly = false): EditorView {
  const parent = document.createElement("div");
  document.body.append(parent);
  view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [model.extension, EditorState.readOnly.of(readOnly)],
    }),
  });
  return view;
}

/** Opens Find on a fresh editor holding `doc`. */
function find(doc: string, readOnly = false): { model: FileFindModel; editor: EditorView } {
  const model = new FileFindModel();
  const editor = mount(doc, model, readOnly);
  model.open(editor);
  return { model, editor };
}

function selectedText(editor: EditorView): string {
  const { from, to } = editor.state.selection.main;
  return editor.state.sliceDoc(from, to);
}

/** Runs the layout reads CodeMirror queued for the next animation frame. */
function flushMeasure(): void {
  for (const frame of frames.splice(0)) frame(0);
}

function box(top: number, bottom: number, left = 0, right = 100): Box {
  return { top, bottom, left, right, height: bottom - top };
}

/** Gives the editor, the Find widget and the selected match fixed places on screen. */
function layout(editor: EditorView, input: { editor: Box; widget: Box; match: Box }): HTMLElement {
  const widget = document.createElement("div");
  widget.getBoundingClientRect = () => input.widget as DOMRect;
  editor.scrollDOM.getBoundingClientRect = () => input.editor as DOMRect;
  vi.spyOn(editor, "coordsAtPos").mockReturnValue(input.match);
  return widget;
}

/** The model's own size watcher for the widget; CodeMirror creates observers of its own. */
function widgetObserver(widget: Element): (typeof resizeObservers)[number] {
  const observers = resizeObservers.filter((observer) => observer.observed.includes(widget));
  expect(observers).toHaveLength(1);
  return observers[0]!;
}

function scrollMargins(editor: EditorView): unknown[] {
  return editor.state.facet(EditorView.scrollMargins).map((margins) => margins(editor));
}

const rangePrototype = Range.prototype as unknown as Record<string, unknown>;
let originalGetClientRects: unknown;

beforeEach(() => {
  frames = [];
  resizeObservers = [];
  // jsdom has no layout: CodeMirror's own text measuring needs the method to exist.
  originalGetClientRects = rangePrototype.getClientRects;
  rangePrototype.getClientRects = () => [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly record: (typeof resizeObservers)[number];
      constructor(callback: () => void) {
        this.record = { callback, observed: [], disconnected: false };
        resizeObservers.push(this.record);
      }
      observe(element: Element): void {
        this.record.observed.push(element);
      }
      disconnect(): void {
        this.record.disconnected = true;
      }
    },
  );
});

afterEach(() => {
  view?.destroy();
  view = null;
  document.body.replaceChildren();
  rangePrototype.getClientRects = originalGetClientRects;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FileFindModel panel lifetime", () => {
  it("is closed until Find is opened on an editor", () => {
    const model = new FileFindModel();
    mount("alpha", model);

    model.open();

    expect(model.getSnapshot()).toMatchObject({ open: false, query: "", total: 0 });
  });

  it("opens over an editable document and tells subscribers", () => {
    const model = new FileFindModel();
    const editor = mount("alpha", model);
    const listener = vi.fn();
    const unsubscribe = model.subscribe(listener);

    model.open(editor);

    expect(model.getSnapshot()).toMatchObject({ open: true, placement: "top", readOnly: false });
    expect(listener).toHaveBeenCalled();

    listener.mockClear();
    unsubscribe();
    model.setSearch("alpha");
    expect(listener).not.toHaveBeenCalled();
  });

  it("reports a read-only document so replace can be withheld", () => {
    const { model } = find("alpha", true);

    expect(model.getSnapshot().readOnly).toBe(true);
  });

  it("closes, returns focus to the editor, and reopens on the remembered editor", () => {
    const { model, editor } = find("alpha");
    const focus = vi.spyOn(editor, "focus");

    model.close();

    expect(model.getSnapshot().open).toBe(false);
    expect(focus).toHaveBeenCalledTimes(1);

    model.open();
    expect(model.getSnapshot().open).toBe(true);
  });

  it("does nothing when asked to act before any editor exists", () => {
    const model = new FileFindModel();

    model.close();
    model.next();
    model.previous();
    model.replace();
    model.replaceAll();
    model.setSearch("alpha");

    expect(model.getSnapshot()).toMatchObject({ open: false, query: "", total: 0 });
  });

  it("leaves the browser's own find shortcut to the pane instead of opening the panel", () => {
    const model = new FileFindModel();
    const editor = mount("alpha", model);

    editor.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }),
    );

    expect(model.getSnapshot().open).toBe(false);
  });
});

describe("FileFindModel searching", () => {
  it("counts the matches and selects the first one from the cursor", () => {
    const { model, editor } = find("alpha beta alpha gamma alpha");

    model.setSearch("alpha");

    expect(model.getSnapshot()).toMatchObject({
      query: "alpha",
      total: 3,
      current: 1,
      limited: false,
    });
    expect(selectedText(editor)).toBe("alpha");
    expect(editor.state.selection.main.from).toBe(0);
  });

  it("steps through the matches in both directions, wrapping at the ends", () => {
    const { model } = find("alpha beta alpha gamma alpha");
    model.setSearch("alpha");

    model.next();
    expect(model.getSnapshot().current).toBe(2);
    model.next();
    model.next();
    expect(model.getSnapshot().current).toBe(1);
    model.previous();
    expect(model.getSnapshot().current).toBe(3);
  });

  it("reports no matches without moving the selection", () => {
    const { model, editor } = find("alpha beta");

    model.setSearch("delta");

    expect(model.getSnapshot()).toMatchObject({ query: "delta", total: 0, current: 0 });
    expect(editor.state.selection.main.empty).toBe(true);
  });

  it("matches the query literally, not as a pattern", () => {
    const { model } = find("a.c abc a.c");

    model.setSearch("a.c");

    expect(model.getSnapshot().total).toBe(2);
  });

  it("recounts when the document changes under an open search", () => {
    const { model, editor } = find("alpha beta");
    model.setSearch("alpha");
    expect(model.getSnapshot().total).toBe(1);

    editor.dispatch({ changes: { from: editor.state.doc.length, insert: " alpha alpha" } });

    expect(model.getSnapshot().total).toBe(3);
  });

  it("shows no current match once the selection moves off the matches", () => {
    const { model, editor } = find("alpha beta alpha");
    model.setSearch("alpha");

    editor.dispatch({ selection: { anchor: 7 } });

    expect(model.getSnapshot()).toMatchObject({ current: 0, total: 2 });
  });

  it("stops counting at the status limit and says so", () => {
    const { model } = find("a\n".repeat(10_050));

    model.setSearch("a");

    expect(model.getSnapshot()).toMatchObject({ total: 10_000, limited: true });

    model.setSearch("b");
    expect(model.getSnapshot()).toMatchObject({ total: 0, limited: false });
  });

  it("seeds the query from a single-line selection when Find opens", () => {
    const model = new FileFindModel();
    const editor = mount("alpha beta\ngamma", model);
    editor.dispatch({ selection: { anchor: 6, head: 10 } });

    model.open(editor);

    expect(model.getSnapshot().query).toBe("beta");
  });

  it("keeps the previous query when the selection spans lines", () => {
    const { model, editor } = find("alpha beta\ngamma alpha");
    model.setSearch("alpha");
    model.close();
    editor.dispatch({ selection: { anchor: 6, head: 16 } });

    model.open(editor);

    expect(model.getSnapshot()).toMatchObject({ open: true, query: "alpha" });
  });
});

describe("FileFindModel replacing", () => {
  it("replaces the current match, then every remaining match", () => {
    const { model, editor } = find("alpha beta alpha gamma alpha");
    model.setSearch("alpha");
    model.setReplacement("omega");
    expect(model.getSnapshot()).toMatchObject({ query: "alpha", replacement: "omega" });

    model.replace();

    expect(editor.state.doc.toString()).toBe("omega beta alpha gamma alpha");
    expect(model.getSnapshot().total).toBe(2);

    model.replaceAll();

    expect(editor.state.doc.toString()).toBe("omega beta omega gamma omega");
    expect(model.getSnapshot().total).toBe(0);
  });

  it("keeps the replacement text while the query changes", () => {
    const { model } = find("alpha beta");
    model.setReplacement("omega");

    model.setSearch("beta");

    expect(model.getSnapshot()).toMatchObject({ query: "beta", replacement: "omega", total: 1 });
  });
});

describe("FileFindModel widget placement", () => {
  const editorBox = box(0, 400);

  it("keeps matches clear of the widget by reserving its height at the top", () => {
    const { model, editor } = find("alpha beta alpha");
    model.setSearch("alpha");
    expect(scrollMargins(editor)).toContainEqual(null);

    model.setWidgetNode(
      layout(editor, { editor: editorBox, widget: box(8, 48, 60, 100), match: box(200, 216) }),
    );

    expect(scrollMargins(editor)).toContainEqual({ top: 48 });
  });

  it("moves to the bottom when it would cover the selected match, and reserves room there", () => {
    const { model, editor } = find("alpha beta alpha");
    model.setSearch("alpha");
    const listener = vi.fn();
    model.subscribe(listener);
    const widget = layout(editor, {
      editor: editorBox,
      widget: box(8, 48, 60, 100),
      match: box(10, 26, 0, 80),
    });

    model.setWidgetNode(widget);
    flushMeasure();

    expect(model.getSnapshot().placement).toBe("bottom");
    expect(listener).toHaveBeenCalled();

    widget.getBoundingClientRect = () => box(352, 392, 60, 100) as DOMRect;
    expect(scrollMargins(editor)).toContainEqual({ bottom: 48 });
  });

  it("returns to the top when the match is under it at the bottom", () => {
    const { model, editor } = find("alpha beta alpha");
    model.setSearch("alpha");
    const widget = layout(editor, {
      editor: editorBox,
      widget: box(8, 48, 60, 100),
      match: box(10, 26, 0, 80),
    });
    model.setWidgetNode(widget);
    flushMeasure();
    expect(model.getSnapshot().placement).toBe("bottom");

    widget.getBoundingClientRect = () => box(352, 392, 60, 100) as DOMRect;
    vi.mocked(editor.coordsAtPos).mockReturnValue(box(360, 376, 0, 80));
    widgetObserver(widget).callback();
    flushMeasure();

    expect(model.getSnapshot().placement).toBe("top");
  });

  it.each([
    ["the match is elsewhere on screen", box(200, 216, 0, 80)],
    ["the match ends left of the widget", box(10, 26, 0, 60)],
    ["the match would be covered in either corner", box(-10, 500, 0, 80)],
  ])("stays put when %s", (_name, match) => {
    const { model, editor } = find("alpha beta alpha");
    model.setSearch("alpha");

    model.setWidgetNode(layout(editor, { editor: editorBox, widget: box(8, 48, 60, 100), match }));
    flushMeasure();

    expect(model.getSnapshot().placement).toBe("top");
  });

  it("stays put while nothing is selected, the match is off-screen, or the widget has no size", () => {
    const { model, editor } = find("alpha beta alpha");
    const widget = layout(editor, {
      editor: editorBox,
      widget: box(8, 48, 60, 100),
      match: box(10, 26, 0, 80),
    });
    model.setWidgetNode(widget);
    flushMeasure();
    expect(model.getSnapshot().placement).toBe("top");

    model.setSearch("alpha");
    vi.mocked(editor.coordsAtPos).mockReturnValue(null);
    widgetObserver(widget).callback();
    flushMeasure();
    expect(model.getSnapshot().placement).toBe("top");

    vi.mocked(editor.coordsAtPos).mockReturnValue(box(10, 26, 0, 80));
    widget.getBoundingClientRect = () => box(8, 8, 60, 100) as DOMRect;
    widgetObserver(widget).callback();
    flushMeasure();
    expect(model.getSnapshot().placement).toBe("top");
    expect(scrollMargins(editor)).toContainEqual(null);
  });

  it("watches the widget's size and stops when the widget goes away", () => {
    const { model, editor } = find("alpha beta alpha");
    const widget = layout(editor, {
      editor: editorBox,
      widget: box(8, 48, 60, 100),
      match: box(200, 216),
    });

    model.setWidgetNode(widget);
    model.setWidgetNode(widget);

    const observer = widgetObserver(widget);
    expect(observer.disconnected).toBe(false);

    model.setWidgetNode(null);

    expect(observer.disconnected).toBe(true);
    expect(scrollMargins(editor)).toContainEqual(null);
  });

  it("goes back to the top corner the next time Find opens", () => {
    const { model, editor } = find("alpha beta alpha");
    model.setSearch("alpha");
    model.setWidgetNode(
      layout(editor, { editor: editorBox, widget: box(8, 48, 60, 100), match: box(10, 26, 0, 80) }),
    );
    flushMeasure();
    expect(model.getSnapshot().placement).toBe("bottom");

    model.close();
    expect(model.getSnapshot()).toMatchObject({ open: false, placement: "top" });

    model.open();
    expect(model.getSnapshot()).toMatchObject({ open: true, placement: "top" });
  });
});
