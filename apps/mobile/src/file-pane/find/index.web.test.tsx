// @vitest-environment jsdom
import React, { forwardRef, useImperativeHandle } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileFind, FileFindModel } from "./index.web";

interface WidgetProps {
  query: string;
  status: string;
  canNavigate: boolean;
  onQueryChange: (query: string) => void;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
  replace?: {
    value: string;
    onChange: (value: string) => void;
    onReplace: () => void;
    onReplaceAll: () => void;
  };
}

const h = vi.hoisted(() => ({
  interactive: true,
  active: true,
  overlayOpen: false,
  widget: null as unknown,
  focusWidget: null as unknown as () => void,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("@/pane-find", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/pane-find")>()),
  PaneFind: forwardRef(function PaneFind(props: unknown, ref) {
    h.widget = props;
    useImperativeHandle(ref, () => ({ focus: () => h.focusWidget() }));
    return <div data-testid="pane-find" />;
  }),
}));
vi.mock("@/panels/pane-context", () => ({
  usePaneFocus: () => ({ isInteractive: h.interactive }),
}));
vi.mock("@/lib/overlay-root", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/overlay-root")>()),
  hasActiveWebOverlay: () => h.overlayOpen,
}));
vi.mock("@/hooks/use-retained-panel-active", () => ({
  useRetainedPanelActive: () => h.active,
}));

let view: EditorView | null = null;
let model: FileFindModel;
const rangePrototype = Range.prototype as unknown as Record<string, unknown>;
let originalGetClientRects: unknown;

function mountEditor(doc: string, readOnly = false): EditorView {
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

function mountFind(editor: EditorView | null = view) {
  return render(<FileFind model={model} editor={{ current: editor }} />);
}

function widget(): WidgetProps {
  return h.widget as WidgetProps;
}

function pressFind(init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "f",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    document.body.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  originalGetClientRects = rangePrototype.getClientRects;
  rangePrototype.getClientRects = () => [];
  h.interactive = true;
  h.active = true;
  h.overlayOpen = false;
  h.widget = null;
  h.focusWidget = vi.fn();
  model = new FileFindModel();
});

afterEach(() => {
  cleanup();
  view?.destroy();
  view = null;
  document.body.replaceChildren();
  rangePrototype.getClientRects = originalGetClientRects;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FileFind shortcut", () => {
  it("shows nothing until Find is opened", () => {
    mountEditor("alpha beta");
    const { container } = mountFind();

    expect(container.childElementCount).toBe(0);
  });

  it("opens Find on the editor on the Find shortcut, and refocuses the query on a repeat", () => {
    mountEditor("alpha beta");
    mountFind();

    const event = pressFind();

    expect(event.defaultPrevented).toBe(true);
    expect(model.getSnapshot().open).toBe(true);
    expect(screen.getByTestId("pane-find")).toBeTruthy();
    // The widget focuses its own query field as it mounts.
    expect(h.focusWidget).not.toHaveBeenCalled();

    pressFind();

    expect(h.focusWidget).toHaveBeenCalledTimes(1);
    expect(model.getSnapshot().open).toBe(true);
  });

  it.each([
    ["the pane is not interactive", () => (h.interactive = false), {}],
    ["its tab is in the background", () => (h.active = false), {}],
    ["an overlay is open over the pane", () => (h.overlayOpen = true), {}],
    ["an IME is composing", () => {}, { isComposing: true }],
    ["Shift is held", () => {}, { shiftKey: true }],
    ["another key is pressed", () => {}, { key: "g" }],
  ])("leaves the keystroke alone when %s", (_name, arrange, init) => {
    arrange();
    mountEditor("alpha beta");
    mountFind();

    const event = pressFind(init);

    expect(event.defaultPrevented).toBe(false);
    expect(model.getSnapshot().open).toBe(false);
  });

  it("leaves a keystroke that something else already handled", () => {
    mountEditor("alpha beta");
    mountFind();
    const claim = (event: Event) => event.preventDefault();
    document.body.addEventListener("keydown", claim);

    pressFind();
    document.body.removeEventListener("keydown", claim);

    expect(model.getSnapshot().open).toBe(false);
  });

  it("stops listening once it unmounts", () => {
    mountEditor("alpha beta");
    const find = mountFind();
    find.unmount();

    const event = pressFind();

    expect(event.defaultPrevented).toBe(false);
    expect(model.getSnapshot().open).toBe(false);
  });
});

describe("FileFind widget", () => {
  function openFind(doc: string, readOnly = false) {
    const editor = mountEditor(doc, readOnly);
    const find = mountFind();
    act(() => model.open(editor));
    return { editor, find };
  }

  it("starts with an empty query, no status and nothing to navigate", () => {
    openFind("alpha beta alpha");

    expect(widget()).toMatchObject({ query: "", status: "", canNavigate: false });
  });

  it("reports the position among the matches as the query is typed", () => {
    openFind("alpha beta alpha");

    act(() => widget().onQueryChange("alpha"));

    expect(widget()).toMatchObject({
      query: "alpha",
      status: 'paneFind.position {"current":1,"total":"2"}',
      canNavigate: true,
    });

    act(() => widget().onNext());
    expect(widget().status).toBe('paneFind.position {"current":2,"total":"2"}');

    act(() => widget().onPrevious());
    expect(widget().status).toBe('paneFind.position {"current":1,"total":"2"}');
  });

  it("reports only the total once the selection leaves the matches", () => {
    const { editor } = openFind("alpha beta alpha");
    act(() => widget().onQueryChange("alpha"));

    act(() => editor.dispatch({ selection: { anchor: 7 } }));

    expect(widget().status).toBe('paneFind.total {"total":"2"}');
  });

  it("says when nothing matches", () => {
    openFind("alpha beta");

    act(() => widget().onQueryChange("delta"));

    expect(widget()).toMatchObject({ status: "paneFind.noMatches", canNavigate: false });
  });

  it("marks a count that stopped at the limit", () => {
    openFind("a\n".repeat(10_050));

    act(() => widget().onQueryChange("a"));

    expect(widget().status).toBe('paneFind.position {"current":1,"total":"10000+"}');
  });

  it("replaces through the widget in an editable file", () => {
    const { editor } = openFind("alpha beta alpha");
    act(() => widget().onQueryChange("alpha"));

    act(() => widget().replace!.onChange("omega"));
    expect(widget().replace!.value).toBe("omega");

    act(() => widget().replace!.onReplace());
    expect(editor.state.doc.toString()).toBe("omega beta alpha");

    act(() => widget().replace!.onReplaceAll());
    expect(editor.state.doc.toString()).toBe("omega beta omega");
  });

  it("offers no replace in a read-only file", () => {
    openFind("alpha beta", true);

    expect(widget().replace).toBeUndefined();
  });

  it("closes from the widget and hands its node to the model for measuring", () => {
    const setWidgetNode = vi.spyOn(model, "setWidgetNode");
    const { find } = openFind("alpha beta");

    expect(setWidgetNode).toHaveBeenCalledWith(expect.any(HTMLElement));

    act(() => widget().onClose());

    expect(find.container.childElementCount).toBe(0);
    expect(setWidgetNode).toHaveBeenLastCalledWith(null);
  });
});
