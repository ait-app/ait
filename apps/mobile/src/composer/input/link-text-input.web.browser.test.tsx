import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { userEvent } from "vitest/browser";
import { afterEach, describe, expect, it } from "vitest";
import { LinkTextInput } from "./link-text-input.web";
import type { LinkTextInputHandle } from "./link-text-input.types";

const HEAD = "https://example.com/reports/2026";
const MIDDLE = "/quarter-4/regional/sales-by-team";
const TAIL = "/summary.html#q4";
const URL = `${HEAD}${MIDDLE}${TAIL}`;
const SHORT = `${HEAD}…${TAIL}`;

// The editor answers the platform's own undo key.
const MOD = /Mac/i.test(navigator.userAgent) ? "Meta" : "Control";
const UNDO = `{${MOD}>}z{/${MOD}}`;
const REDO = `{${MOD}>}{Shift>}z{/Shift}{/${MOD}}`;

interface Mounted {
  root: Root;
  container: HTMLDivElement;
  textarea: HTMLTextAreaElement;
  handle: LinkTextInputHandle;
  changes: string[];
}

const mounted: Mounted[] = [];

function mount(initialValue = ""): Mounted {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const ref = React.createRef<LinkTextInputHandle>();
  const changes: string[] = [];
  act(() => {
    root.render(
      <LinkTextInput
        ref={ref}
        initialValue={initialValue}
        collapseLongUrls
        multiline
        onChangeText={(text) => changes.push(text)}
      />,
    );
  });
  const textarea = container.querySelector("textarea");
  if (!textarea || !ref.current) throw new Error("the editor did not render a textarea");
  textarea.focus();
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  const editor = { root, container, textarea, handle: ref.current, changes };
  mounted.push(editor);
  return editor;
}

/** Inserts text at the caret the way a paste does: one browser edit, with its own undo entry. */
function paste(text: string): void {
  if (!document.execCommand("insertText", false, text)) {
    throw new Error("the browser refused to insert text");
  }
}

function copy(textarea: HTMLTextAreaElement, type: "copy" | "cut" = "copy"): string | null {
  const event = new ClipboardEvent(type, {
    clipboardData: new DataTransfer(),
    bubbles: true,
    cancelable: true,
  });
  textarea.dispatchEvent(event);
  return event.defaultPrevented ? (event.clipboardData?.getData("text/plain") ?? null) : null;
}

afterEach(() => {
  for (const editor of mounted.splice(0)) {
    act(() => editor.root.unmount());
    editor.container.remove();
  }
});

describe("LinkTextInput in a browser", () => {
  it("collapses a pasted URL and keeps typing after it", async () => {
    const editor = mount();
    await userEvent.keyboard("read ");
    paste(URL);
    expect(editor.textarea.value).toBe(`read ${SHORT}`);
    expect(editor.textarea.selectionStart).toBe(5 + SHORT.length);

    await userEvent.keyboard(" now");
    expect(editor.textarea.value).toBe(`read ${SHORT} now`);
    expect(editor.handle.getText()).toBe(`read ${URL} now`);
    expect(editor.changes.at(-1)).toBe(`read ${URL} now`);
  });

  it("edits the end of a collapsed URL in place", async () => {
    const editor = mount(URL);
    await userEvent.keyboard("{Backspace}{Backspace}");
    expect(editor.handle.getText()).toBe(URL.slice(0, -2));
    expect(editor.textarea.value).toBe(`${HEAD}…${URL.slice(-18, -2)}`);
    expect(editor.textarea.selectionStart).toBe(editor.textarea.value.length);

    await userEvent.keyboard("q9");
    expect(editor.handle.getText()).toBe(`${URL.slice(0, -2)}q9`);
    expect(editor.textarea.value).toBe(`${HEAD}…${TAIL.slice(0, -2)}q9`);
  });

  it("undoes and redoes with the keyboard through the full text", async () => {
    const editor = mount();
    await userEvent.keyboard("read ");
    paste(URL);
    await userEvent.keyboard(" now");

    await userEvent.keyboard(UNDO);
    expect(editor.textarea.value).toBe(`read ${SHORT}`);
    await userEvent.keyboard(UNDO);
    expect(editor.textarea.value).toBe("read ");
    expect(editor.handle.getText()).toBe("read ");

    await userEvent.keyboard(REDO);
    expect(editor.textarea.value).toBe(`read ${SHORT}`);
    expect(editor.handle.getText()).toBe(`read ${URL}`);

    await userEvent.keyboard(`${UNDO}${UNDO}${UNDO}`);
    expect(editor.textarea.value).toBe("");
    expect(editor.changes.at(-1)).toBe("");
  });

  it("restores a deleted URL in full when the browser's own undo runs", async () => {
    const editor = mount(`a ${URL} b`);
    editor.textarea.setSelectionRange(2, 2 + SHORT.length);
    await userEvent.keyboard("{Delete}");
    expect(editor.handle.getText()).toBe("a  b");

    // The browser has the deletion in its own history, which holds the short form.
    document.execCommand("undo");
    expect(editor.textarea.value).toBe(`a ${SHORT} b`);
    expect(editor.handle.getText()).toBe(`a ${URL} b`);

    document.execCommand("redo");
    expect(editor.textarea.value).toBe("a  b");
    expect(editor.handle.getText()).toBe("a  b");
    expect(editor.changes.slice(-3)).toEqual(["a  b", `a ${URL} b`, "a  b"]);
  });

  it("stays scrolled where the URL was pasted", async () => {
    const lines = Array.from({ length: 60 }, (_, index) => `line ${index}`).join("\n");
    const editor = mount(lines);
    editor.textarea.style.height = "80px";
    const caret = lines.indexOf("line 30") + "line 30".length;
    editor.textarea.setSelectionRange(caret, caret);
    await userEvent.keyboard(" ");
    const scrollTop = editor.textarea.scrollTop;
    expect(scrollTop).toBeGreaterThan(0);

    paste(URL);
    expect(editor.textarea.value).toContain(`line 30 ${SHORT}\nline 31`);
    expect(editor.textarea.scrollTop).toBe(scrollTop);
    expect(editor.textarea.selectionStart).toBe(caret + 1 + SHORT.length);
  });

  it("puts the full URL on the clipboard for copy and cut", () => {
    const editor = mount(`a ${URL} b`);
    editor.textarea.select();
    expect(copy(editor.textarea)).toBe(`a ${URL} b`);

    editor.textarea.setSelectionRange(0, 1);
    expect(copy(editor.textarea)).toBeNull();

    editor.textarea.setSelectionRange(2, 3 + SHORT.length);
    expect(copy(editor.textarea, "cut")).toBe(`${URL} `);
    expect(editor.textarea.value).toBe("a b");
    expect(editor.handle.getText()).toBe("a b");
    expect(editor.textarea.selectionStart).toBe(2);
  });
});
