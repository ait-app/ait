// @vitest-environment jsdom
import React from "react";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { Vim, getCM } from "@replit/codemirror-vim";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useUnistyles } from "react-native-unistyles";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { EditorVisualTheme } from "./extensions.web";
import { FileEditorModel } from "./model";
import { FileEditorView } from "./view.web";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/pane-find", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/pane-find")>()),
  PaneFind: () => <div data-testid="pane-find" />,
}));
vi.mock("@/panels/pane-context", () => ({
  usePaneFocus: () => ({ isInteractive: true }),
}));

type Props = React.ComponentProps<typeof FileEditorView>;

const rangePrototype = Range.prototype as unknown as Record<string, unknown>;
let originalGetClientRects: unknown;
let model: FileEditorModel;
let write: ReturnType<typeof vi.fn>;
let onCursorChange: Mock<Props["onCursorChange"]>;
let onVimModeChange: Mock<Props["onVimModeChange"]>;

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

function createModel(content: string): FileEditorModel {
  write = vi.fn(async (input: { content: string }) => ({
    status: "ok",
    size: input.content.length,
    modifiedAt: "2026-08-21T00:00:00.000Z",
    revision: "rev-2",
  }));
  return new FileEditorModel({
    file: {
      content,
      hasBom: false,
      version: {
        status: "ready",
        cwd: "/workspace",
        path: "src/main.ts",
        size: content.length,
        modifiedAt: "2026-08-20T00:00:00.000Z",
        revision: "rev-1",
      },
    },
    session: { write } as unknown as ConstructorParameters<typeof FileEditorModel>[0]["session"],
  });
}

function element(overrides: Partial<Props> = {}) {
  return (
    <FileEditorView
      model={model}
      filename="src/main.ts"
      location={{ path: "src/main.ts" }}
      navigationRevision={1}
      vimEnabled={false}
      theme={lightTheme}
      onCursorChange={onCursorChange}
      onVimModeChange={onVimModeChange}
      {...overrides}
    />
  );
}

function open(content: string, overrides: Partial<Props> = {}) {
  model = createModel(content);
  return render(element(overrides));
}

function editor(): EditorView {
  const view = EditorView.findFromDOM(screen.getByTestId("file-source-editor"));
  expect(view).not.toBeNull();
  return view!;
}

function type(text: string, at = editor().state.doc.length): void {
  act(() => {
    editor().dispatch({
      changes: { from: at, insert: text },
      selection: { anchor: at + text.length },
    });
  });
}

function press(init: KeyboardEventInit): void {
  act(() => {
    editor().contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
    );
  });
}

/** A new version of the file arriving from disk. */
function changeOnDisk(content: string): void {
  act(() => {
    model.receiveFileObservation({
      status: "ready",
      file: {
        content,
        hasBom: false,
        version: {
          status: "ready",
          cwd: "/workspace",
          path: "src/main.ts",
          size: content.length,
          modifiedAt: "2026-08-22T00:00:00.000Z",
          revision: "rev-disk",
        },
      },
    });
  });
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
  onCursorChange = vi.fn<Props["onCursorChange"]>();
  onVimModeChange = vi.fn<Props["onVimModeChange"]>();
});

afterEach(() => {
  cleanup();
  model.dispose();
  rangePrototype.getClientRects = originalGetClientRects;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FileEditorView document", () => {
  it("opens the model's content in a labelled editor with the cursor at the start", () => {
    open("one\ntwo");

    expect(editor().state.doc.toString()).toBe("one\ntwo");
    expect(screen.getByLabelText("Source editor for src/main.ts")).toBe(
      screen.getByTestId("file-source-editor"),
    );
    expect(onCursorChange).toHaveBeenCalledWith({ line: 1, column: 1 });
    expect(onVimModeChange).toHaveBeenLastCalledWith(null);
  });

  it("hands typed text to the model and reports where the cursor went", () => {
    open("one\ntwo");

    type("!");

    expect(model.getSnapshot()).toMatchObject({ content: "one\ntwo!", status: "dirty" });
    expect(onCursorChange).toHaveBeenLastCalledWith({ line: 2, column: 5 });
  });

  it("reports cursor moves that change no text", () => {
    open("one\ntwo");

    act(() => editor().dispatch({ selection: { anchor: 2 } }));

    expect(onCursorChange).toHaveBeenLastCalledWith({ line: 1, column: 3 });
    expect(model.getSnapshot().status).toBe("clean");
  });

  it("keeps the file's own line endings when handing edits to the model", () => {
    open("one\r\ntwo");
    expect(editor().state.doc.lines).toBe(2);

    type("!");

    expect(model.getSnapshot().content).toBe("one\r\ntwo!");
  });

  it("shows a change from disk without treating it as an edit or an undo step", () => {
    open("one\ntwo");
    act(() => editor().dispatch({ selection: { anchor: 7 } }));

    changeOnDisk("zero");

    expect(editor().state.doc.toString()).toBe("zero");
    expect(editor().state.selection.main.head).toBe(4);
    expect(model.getSnapshot()).toMatchObject({ content: "zero", status: "clean" });

    act(() => {
      undo(editor());
    });
    expect(editor().state.doc.toString()).toBe("zero");
  });

  it("saves on the save shortcut", () => {
    open("one");
    type("!");

    press({ key: "s", ctrlKey: true });

    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({ content: "one!", expectedRevision: "rev-1" }),
    );
  });

  it("destroys the editor when it unmounts", () => {
    const view = open("one");
    const host = screen.getByTestId("file-source-editor");
    expect(host.querySelector(".cm-editor")).not.toBeNull();

    view.unmount();

    expect(host.querySelector(".cm-editor")).toBeNull();
  });

  it("opens Find over the editor on the Find shortcut", () => {
    open("one two one");
    expect(screen.queryByTestId("pane-find")).toBeNull();

    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });

    expect(screen.getByTestId("pane-find")).toBeTruthy();
  });
});

describe("FileEditorView navigation", () => {
  const text = "one\ntwo\nthree\nfour";

  it("puts the cursor at the start of the requested line", () => {
    open(text, { location: { path: "src/main.ts", lineStart: 3 } });

    expect(editor().state.selection.main).toMatchObject({ from: 8, to: 8 });
    expect(onCursorChange).toHaveBeenLastCalledWith({ line: 3, column: 1 });
  });

  it("selects a requested range of lines", () => {
    open(text, { location: { path: "src/main.ts", lineStart: 2, lineEnd: 3 } });

    const { from, to } = editor().state.selection.main;
    expect(editor().state.sliceDoc(from, to)).toBe("two\nthree");
  });

  it("clamps a line past the end of the file to its last line", () => {
    open(text, { location: { path: "src/main.ts", lineStart: 40, lineEnd: 50 } });

    expect(editor().state.selection.main).toMatchObject({ from: 14, to: 14 });
  });

  it("returns to the requested line when the same location is opened again", () => {
    const location = { path: "src/main.ts", lineStart: 2 };
    const view = open(text, { location });
    act(() => editor().dispatch({ selection: { anchor: 0 } }));

    view.rerender(element({ location, navigationRevision: 2 }));

    expect(editor().state.selection.main.from).toBe(4);
  });

  it("leaves the cursor alone when no line is requested", () => {
    const view = open(text);
    act(() => editor().dispatch({ selection: { anchor: 5 } }));

    view.rerender(element({ navigationRevision: 2 }));

    expect(editor().state.selection.main.from).toBe(5);
  });
});

describe("FileEditorView presentation", () => {
  it("wraps lines for Markdown only, following the file it shows", () => {
    const wraps = () => editor().contentDOM.classList.contains("cm-lineWrapping");
    const view = open("# Title");
    expect(wraps()).toBe(false);

    view.rerender(element({ filename: "docs/README.md" }));
    expect(wraps()).toBe(true);

    view.rerender(element({ filename: "src/other.ts" }));
    expect(wraps()).toBe(false);
  });

  it("wraps from the start when it opens on a Markdown file", () => {
    open("# Title", { filename: "docs/README.md" });

    expect(editor().contentDOM.classList.contains("cm-lineWrapping")).toBe(true);
  });

  it("follows the app between light and dark", () => {
    const view = open("one");
    expect(editor().state.facet(EditorView.darkTheme)).toBe(false);

    view.rerender(element({ theme: visualTheme("dark") }));

    expect(editor().state.facet(EditorView.darkTheme)).toBe(true);
    expect(editor().state.doc.toString()).toBe("one");
  });
});

describe("FileEditorView vim keybindings", () => {
  it("starts in normal mode and reports mode changes", () => {
    open("one", { vimEnabled: true });
    expect(onVimModeChange).toHaveBeenLastCalledWith("NORMAL");

    const cm = getCM(editor())!;
    act(() => {
      Vim.handleKey(cm, "i", "user");
    });
    expect(onVimModeChange).toHaveBeenLastCalledWith("INSERT");

    act(() => {
      Vim.handleKey(cm, "<Esc>", "user");
    });
    expect(onVimModeChange).toHaveBeenLastCalledWith("NORMAL");
  });

  it("saves the file on :w", () => {
    open("one", { vimEnabled: true });
    type("!");

    act(() => {
      Vim.handleEx(getCM(editor()) as Parameters<typeof Vim.handleEx>[0], "w");
    });

    expect(write).toHaveBeenCalledWith(expect.objectContaining({ content: "one!" }));
  });

  it("drops the mode indicator and stops listening when vim is turned off", () => {
    const view = open("one", { vimEnabled: true });
    const cm = getCM(editor())!;

    view.rerender(element({ vimEnabled: false }));

    expect(onVimModeChange).toHaveBeenLastCalledWith(null);
    expect(getCM(editor())).toBeNull();

    onVimModeChange.mockClear();
    act(() => {
      cm.signal("vim-mode-change", { mode: "insert" });
    });
    expect(onVimModeChange).not.toHaveBeenCalled();
  });

  it("turns vim on for an editor that started without it", () => {
    const view = open("one");
    expect(getCM(editor())).toBeNull();

    view.rerender(element({ vimEnabled: true }));

    expect(getCM(editor())).not.toBeNull();
    expect(onVimModeChange).toHaveBeenLastCalledWith("NORMAL");
  });
});
