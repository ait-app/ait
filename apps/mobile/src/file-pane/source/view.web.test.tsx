// @vitest-environment jsdom
import React from "react";
import { language } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useUnistyles } from "react-native-unistyles";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditorVisualTheme } from "../editor/extensions.web";
import { SOURCE_PRESENTATION_BUDGETS } from "./presentation";
import { FileSourceView } from "./view.web";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/pane-find", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/pane-find")>()),
  PaneFind: (props: { replace?: unknown }) => (
    <div data-testid="pane-find" data-replace={String(props.replace !== undefined)} />
  ),
}));
vi.mock("@/panels/pane-context", () => ({
  usePaneFocus: () => ({ isInteractive: true }),
}));

type Props = React.ComponentProps<typeof FileSourceView>;

const rangePrototype = Range.prototype as unknown as Record<string, unknown>;
let originalGetClientRects: unknown;

function visualTheme(colorScheme: "light" | "dark"): EditorVisualTheme {
  const { theme } = useUnistyles();
  return {
    colorScheme,
    background: "#ffffff",
    foreground: "#111111",
    cursor: "#222222",
    foregroundMuted: "#666666",
    border: "#dddddd",
    selection: "#ccddff",
    monoFont: "monospace",
    codeFontSize: 13,
    syntax: theme.colors.syntax,
  };
}

const lightTheme = visualTheme("light");
/** The effect type `EditorView.scrollIntoView` produces. */
const scrollEffect = (EditorView.scrollIntoView(0) as unknown as { type: unknown }).type;

function element(overrides: Partial<Props> = {}) {
  return (
    <FileSourceView
      content={"one\ntwo\nthree"}
      filename="src/main.ts"
      location={{ path: "src/main.ts" }}
      navigationRevision={1}
      size={13}
      theme={lightTheme}
      tooLargeMessage="Too large to display"
      {...overrides}
    />
  );
}

function editor(): EditorView {
  const view = EditorView.findFromDOM(screen.getByTestId("file-source-editor"));
  expect(view).not.toBeNull();
  return view!;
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
  // jsdom has no layout: CodeMirror's own text measuring needs the method to exist.
  originalGetClientRects = rangePrototype.getClientRects;
  rangePrototype.getClientRects = () => [];
});

afterEach(() => {
  cleanup();
  rangePrototype.getClientRects = originalGetClientRects;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FileSourceView on web", () => {
  it("shows the source read-only, focusable and labelled with the file name", () => {
    render(element());
    const view = editor();

    expect(view.state.doc.toString()).toBe("one\ntwo\nthree");
    expect(view.state.readOnly).toBe(true);
    expect(view.contentDOM.getAttribute("contenteditable")).toBe("false");
    expect(view.contentDOM.getAttribute("tabindex")).toBe("0");
    expect(view.contentDOM.getAttribute("aria-label")).toBe("Source for src/main.ts");
  });

  it("highlights a file within the highlighting budget", () => {
    render(element());

    expect(editor().state.facet(language)).not.toBeNull();
  });

  it("shows a file over the highlighting budget as plain text", () => {
    render(element({ size: SOURCE_PRESENTATION_BUDGETS.web.highlighted + 1 }));

    expect(editor().state.facet(language)).toBeNull();
    expect(editor().state.doc.toString()).toBe("one\ntwo\nthree");
  });

  it("says a file over the plain-text budget is too large instead of opening it", () => {
    render(element({ size: SOURCE_PRESENTATION_BUDGETS.web.plain + 1 }));

    expect(screen.getByTestId("file-source-too-large").textContent).toBe("Too large to display");
    expect(screen.queryByTestId("file-source-editor")).toBeNull();
  });

  it("follows new content for the same file", () => {
    const view = render(element());
    const mounted = editor();

    view.rerender(element({ content: "changed" }));

    expect(editor()).toBe(mounted);
    expect(editor().state.doc.toString()).toBe("changed");
  });

  it("drops highlighting for a file type it has no grammar for, and follows the theme", () => {
    const view = render(element());

    view.rerender(element({ filename: "notes.unknown-extension", theme: visualTheme("dark") }));

    expect(editor().state.facet(language)).toBeNull();
    expect(editor().state.facet(EditorView.darkTheme)).toBe(true);
  });

  it("scrolls to the requested line, clamped to the file, and again on re-navigation", () => {
    const view = render(element());
    const dispatch = vi.spyOn(editor(), "dispatch");
    /** Document positions the editor was asked to scroll to, in order. */
    const scrollTargets = () =>
      dispatch.mock.calls.flatMap(([spec]) => {
        const effects = (spec as { effects?: unknown }).effects;
        const list: unknown[] = Array.isArray(effects) ? effects : [effects];
        return list
          .filter((effect) => (effect as { type?: unknown } | undefined)?.type === scrollEffect)
          .map((effect) => (effect as { value: { range: { from: number } } }).value.range.from);
      });

    view.rerender(
      element({ location: { path: "src/main.ts", lineStart: 2 }, navigationRevision: 2 }),
    );
    expect(scrollTargets()).toEqual([4]);

    view.rerender(
      element({ location: { path: "src/main.ts", lineStart: 2 }, navigationRevision: 3 }),
    );
    expect(scrollTargets()).toEqual([4, 4]);

    view.rerender(
      element({ location: { path: "src/main.ts", lineStart: 99 }, navigationRevision: 4 }),
    );
    expect(scrollTargets()).toEqual([4, 4, 8]);

    view.rerender(element({ location: { path: "src/main.ts" }, navigationRevision: 5 }));
    expect(scrollTargets()).toEqual([4, 4, 8]);
  });

  it("opens Find without replace on the Find shortcut", () => {
    render(element());

    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });

    expect(screen.getByTestId("pane-find").getAttribute("data-replace")).toBe("false");
  });

  it("destroys the editor when it unmounts", () => {
    const view = render(element());
    const host = screen.getByTestId("file-source-editor");

    view.unmount();

    expect(host.querySelector(".cm-editor")).toBeNull();
  });
});
