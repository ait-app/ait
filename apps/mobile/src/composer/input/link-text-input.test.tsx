/** @vitest-environment jsdom */
import React, { createRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LinkTextInput, composerDisplayText } from "./link-text-input.web";
import type { LinkTextInputHandle } from "./link-text-input.types";

const platform = vi.hoisted(() => ({ os: "non-mac" as "mac" | "non-mac" }));
vi.mock("@/utils/shortcut-platform", () => ({ getShortcutOs: () => platform.os }));

const HEAD = "https://example.com/reports/2026";
const MIDDLE = "/quarter-4/regional/sales-by-team";
const TAIL = "/summary.html#q4";
const URL = `${HEAD}${MIDDLE}${TAIL}`;
const SHORT = `${HEAD}…${TAIL}`;

interface Harness {
  handle: LinkTextInputHandle;
  textarea: HTMLTextAreaElement;
  onChangeText: ReturnType<typeof vi.fn>;
  onSelectionChange: ReturnType<typeof vi.fn>;
}

function mount(initialValue = "", collapseLongUrls = true): Harness {
  const ref = createRef<LinkTextInputHandle>();
  const onChangeText = vi.fn();
  const onSelectionChange = vi.fn();
  render(
    <LinkTextInput
      ref={ref}
      initialValue={initialValue}
      collapseLongUrls={collapseLongUrls}
      multiline
      onChangeText={onChangeText}
      onSelectionChange={onSelectionChange}
    />,
  );
  if (!ref.current) throw new Error("the editor did not expose its handle");
  return {
    handle: ref.current,
    textarea: screen.getByRole("textbox") as HTMLTextAreaElement,
    onChangeText,
    onSelectionChange,
  };
}

/** The textarea's content becomes `display` with the caret at `caret`, as after a user edit. */
function edit(harness: Harness, display: string, caret = display.length): void {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (!setValue) throw new Error("the textarea value setter is unavailable");
  setValue.call(harness.textarea, display);
  harness.textarea.setSelectionRange(caret, caret);
  fireEvent.input(harness.textarea);
}

function selection(textarea: HTMLTextAreaElement): { start: number; end: number } {
  return { start: textarea.selectionStart, end: textarea.selectionEnd };
}

function clipboard() {
  return { setData: vi.fn() };
}

afterEach(() => {
  cleanup();
  platform.os = "non-mac";
});

describe("LinkTextInput", () => {
  it("shows a long URL collapsed and keeps the full text for its owner", () => {
    const harness = mount(`read ${URL} now`);
    expect(harness.textarea.value).toBe(`read ${SHORT} now`);
    expect(harness.handle.getText()).toBe(`read ${URL} now`);
    expect(composerDisplayText(`read ${URL} now`)).toBe(`read ${SHORT} now`);
  });

  it("collapses a pasted URL and leaves the caret after it", () => {
    const harness = mount("read ");
    edit(harness, `read ${URL}`);
    expect(harness.textarea.value).toBe(`read ${SHORT}`);
    expect(selection(harness.textarea)).toEqual({ start: 5 + SHORT.length, end: 5 + SHORT.length });
    expect(harness.onChangeText).toHaveBeenLastCalledWith(`read ${URL}`);

    edit(harness, `read ${SHORT} now`);
    expect(harness.textarea.value).toBe(`read ${SHORT} now`);
    expect(harness.onChangeText).toHaveBeenLastCalledWith(`read ${URL} now`);
  });

  it("applies typing at the end of a collapsed URL to the URL and shows its new end", () => {
    const harness = mount(URL);
    edit(harness, `${SHORT}x`);
    expect(harness.onChangeText).toHaveBeenLastCalledWith(`${URL}x`);
    expect(harness.textarea.value).toBe(`${HEAD}…${TAIL.slice(1)}x`);
    expect(selection(harness.textarea).start).toBe(harness.textarea.value.length);
    expect(harness.handle.getText()).toBe(`${URL}x`);
  });

  it("shows a URL in full once it is short enough", () => {
    const url = `https://example.com/${"a".repeat(45)}`;
    const harness = mount(url);
    expect(harness.textarea.value).toBe(`${url.slice(0, 32)}…${"a".repeat(16)}`);
    edit(harness, harness.textarea.value.slice(0, -1));
    expect(harness.textarea.value).toBe(url.slice(0, -1));
    expect(harness.onChangeText).toHaveBeenLastCalledWith(url.slice(0, -1));
    expect(selection(harness.textarea).start).toBe(64);
  });

  it("removes the whole URL when the selection over it is deleted", () => {
    const harness = mount(`a ${URL} b`);
    edit(harness, "a  b", 2);
    expect(harness.onChangeText).toHaveBeenLastCalledWith("a  b");
    expect(harness.handle.getText()).toBe("a  b");
  });

  it("removes the URL at the caret when two look the same", () => {
    const other = URL.replace("quarter-4", "quarter-3");
    const harness = mount(`${URL} ${other}`);
    expect(harness.textarea.value).toBe(`${SHORT} ${SHORT}`);
    edit(harness, SHORT, 0);
    expect(harness.onChangeText).toHaveBeenLastCalledWith(other);
    expect(harness.handle.getText()).toBe(other);
  });

  it("reports and accepts carets as full-text offsets", () => {
    const harness = mount(`a ${URL} b`);
    harness.textarea.setSelectionRange(2, 2 + SHORT.length);
    expect(harness.handle.getSnapshot?.()).toEqual({
      text: `a ${URL} b`,
      selection: { start: 2, end: 2 + URL.length },
    });

    fireEvent.select(harness.textarea);
    expect(harness.onSelectionChange.mock.lastCall?.[0].nativeEvent.selection).toEqual({
      start: 2,
      end: 2 + URL.length,
    });

    act(() => harness.handle.setSelection({ start: 0, end: 4 + URL.length }));
    expect(selection(harness.textarea)).toEqual({ start: 0, end: 4 + SHORT.length });
  });

  it("shows replacement text collapsed with its selection mapped", () => {
    const harness = mount("old");
    act(() =>
      harness.handle.replaceText(`${URL} done`, { start: URL.length, end: URL.length + 5 }),
    );
    expect(harness.textarea.value).toBe(`${SHORT} done`);
    expect(selection(harness.textarea)).toEqual({ start: SHORT.length, end: SHORT.length + 5 });
    expect(harness.handle.getText()).toBe(`${URL} done`);
    expect(harness.onChangeText).not.toHaveBeenCalled();

    act(() => harness.handle.replaceText("plain"));
    expect(harness.textarea.value).toBe("plain");
    act(() => harness.handle.reset());
    expect(harness.textarea.value).toBe("");
    expect(harness.handle.getText()).toBe("");
  });

  it("reads an edit the textarea has not published yet", () => {
    const harness = mount(`${URL} `);
    fireEvent.compositionStart(harness.textarea);
    edit(harness, `${SHORT} ni`);
    expect(harness.onChangeText).not.toHaveBeenCalled();
    expect(harness.handle.getSnapshot?.().text).toBe(`${URL} ni`);
    expect(harness.handle.getText()).toBe(`${URL} ni`);

    edit(harness, `${SHORT} 你`);
    fireEvent.compositionEnd(harness.textarea);
    expect(harness.onChangeText).toHaveBeenLastCalledWith(`${URL} 你`);
  });

  it("shows every character where collapsing is off, with the same undo", () => {
    const harness = mount(`curl ${URL}`, false);
    expect(harness.textarea.value).toBe(`curl ${URL}`);
    edit(harness, `curl ${URL} -o out`);
    expect(harness.textarea.value).toBe(`curl ${URL} -o out`);
    expect(harness.onChangeText).toHaveBeenLastCalledWith(`curl ${URL} -o out`);

    act(() => harness.handle.replaceText(URL));
    expect(harness.textarea.value).toBe(URL);
    edit(harness, `${URL} pasted words`);
    fireEvent.keyDown(harness.textarea, { key: "z", ctrlKey: true });
    expect(harness.textarea.value).toBe(URL);
  });

  it("passes focus through to the textarea", () => {
    const harness = mount("text");
    act(() => harness.handle.focus());
    expect(harness.handle.isFocused()).toBe(true);
    expect(harness.handle.getNativeRef()).toBe(harness.textarea);
    act(() => harness.handle.blur());
    expect(harness.handle.isFocused()).toBe(false);
  });
});

describe("LinkTextInput clipboard", () => {
  it("copies the full URL when the selection holds a collapsed one", () => {
    const harness = mount(`a ${URL} b`);
    harness.textarea.setSelectionRange(0, 2 + SHORT.length);
    const clipboardData = clipboard();
    expect(fireEvent.copy(harness.textarea, { clipboardData })).toBe(false);
    expect(clipboardData.setData).toHaveBeenCalledWith("text/plain", `a ${URL}`);
  });

  it("leaves a selection without a collapsed URL to the browser", () => {
    const harness = mount(`a ${URL} b`);
    harness.textarea.setSelectionRange(0, 12);
    const clipboardData = clipboard();
    expect(fireEvent.copy(harness.textarea, { clipboardData })).toBe(true);
    expect(fireEvent.cut(harness.textarea, { clipboardData })).toBe(true);
    expect(clipboardData.setData).not.toHaveBeenCalled();
    expect(harness.textarea.value).toBe(`a ${SHORT} b`);
  });

  it("cuts the full URL and removes it from the text", () => {
    const harness = mount(`a ${URL} b`);
    harness.textarea.setSelectionRange(2, 2 + SHORT.length);
    const clipboardData = clipboard();
    expect(fireEvent.cut(harness.textarea, { clipboardData })).toBe(false);
    expect(clipboardData.setData).toHaveBeenCalledWith("text/plain", URL);
    expect(harness.textarea.value).toBe("a  b");
    expect(selection(harness.textarea)).toEqual({ start: 2, end: 2 });
    expect(harness.onChangeText).toHaveBeenLastCalledWith("a  b");
  });

  it("copies instead of cutting from a read-only editor", () => {
    const harness = mount(URL);
    harness.textarea.readOnly = true;
    harness.textarea.setSelectionRange(0, SHORT.length);
    const clipboardData = clipboard();
    fireEvent.cut(harness.textarea, { clipboardData });
    expect(clipboardData.setData).toHaveBeenCalledWith("text/plain", URL);
    expect(harness.textarea.value).toBe(SHORT);
    expect(harness.onChangeText).not.toHaveBeenCalled();
  });

  it("drags the full URL out of the editor", () => {
    const harness = mount(`a ${URL} b`);
    harness.textarea.setSelectionRange(2, 2 + SHORT.length);
    const dataTransfer = clipboard();
    fireEvent.dragStart(harness.textarea, { dataTransfer });
    expect(dataTransfer.setData).toHaveBeenCalledWith("text/plain", URL);

    harness.textarea.setSelectionRange(0, 1);
    dataTransfer.setData.mockClear();
    fireEvent.dragStart(harness.textarea, { dataTransfer });
    expect(dataTransfer.setData).not.toHaveBeenCalled();
  });
});

describe("LinkTextInput undo", () => {
  it("undoes and redoes a pasted URL as the full text", () => {
    const harness = mount("read ");
    edit(harness, `read ${URL}`);
    edit(harness, `read ${SHORT} now`);

    expect(fireEvent.keyDown(harness.textarea, { key: "z", ctrlKey: true })).toBe(false);
    expect(harness.textarea.value).toBe(`read ${SHORT}`);
    expect(harness.onChangeText).toHaveBeenLastCalledWith(`read ${URL}`);

    fireEvent.keyDown(harness.textarea, { key: "z", ctrlKey: true });
    expect(harness.textarea.value).toBe("read ");
    expect(harness.onChangeText).toHaveBeenLastCalledWith("read ");
    expect(selection(harness.textarea)).toEqual({ start: 5, end: 5 });

    fireEvent.keyDown(harness.textarea, { key: "Z", ctrlKey: true, shiftKey: true });
    expect(harness.textarea.value).toBe(`read ${SHORT}`);
    expect(harness.onChangeText).toHaveBeenLastCalledWith(`read ${URL}`);
    expect(harness.handle.getText()).toBe(`read ${URL}`);

    fireEvent.keyDown(harness.textarea, { key: "y", ctrlKey: true });
    expect(harness.textarea.value).toBe(`read ${SHORT} now`);
  });

  it("uses Cmd on macOS and leaves Ctrl+Y to the system", () => {
    platform.os = "mac";
    const harness = mount("");
    edit(harness, "one two");

    expect(fireEvent.keyDown(harness.textarea, { key: "z", ctrlKey: true })).toBe(true);
    expect(harness.textarea.value).toBe("one two");
    expect(fireEvent.keyDown(harness.textarea, { key: "z", metaKey: true })).toBe(false);
    expect(harness.textarea.value).toBe("");

    expect(fireEvent.keyDown(harness.textarea, { key: "y", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(harness.textarea, { key: "y", metaKey: true })).toBe(true);
    expect(harness.textarea.value).toBe("");
    fireEvent.keyDown(harness.textarea, { key: "z", metaKey: true, shiftKey: true });
    expect(harness.textarea.value).toBe("one two");
  });

  it("returns the caret to where a composed edit started", () => {
    const harness = mount(`see ${URL} end`);
    harness.textarea.setSelectionRange(4, 4);
    fireEvent.select(harness.textarea);

    fireEvent.compositionStart(harness.textarea);
    edit(harness, `see ni${SHORT} end`, 6);
    fireEvent.select(harness.textarea);
    edit(harness, `see 你${SHORT} end`, 5);
    fireEvent.compositionEnd(harness.textarea);
    expect(harness.onChangeText).toHaveBeenLastCalledWith(`see 你${URL} end`);

    fireEvent.keyDown(harness.textarea, { key: "z", ctrlKey: true });
    expect(harness.textarea.value).toBe(`see ${SHORT} end`);
    expect(selection(harness.textarea)).toEqual({ start: 4, end: 4 });
  });

  it("brings a deleted URL back in full", () => {
    const harness = mount(`a ${URL} b`);
    edit(harness, "a  b", 2);
    fireEvent.keyDown(harness.textarea, { key: "z", ctrlKey: true });
    expect(harness.textarea.value).toBe(`a ${SHORT} b`);
    expect(harness.handle.getText()).toBe(`a ${URL} b`);
  });

  it("answers a menu's undo and redo, and leaves other input alone", () => {
    const harness = mount("");
    edit(harness, "one two");
    const before = (inputType: string) =>
      fireEvent(
        harness.textarea,
        new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true }),
      );

    expect(before("historyUndo")).toBe(false);
    expect(harness.textarea.value).toBe("");
    expect(before("historyRedo")).toBe(false);
    expect(harness.textarea.value).toBe("one two");
    expect(before("insertText")).toBe(true);
    expect(harness.textarea.value).toBe("one two");
  });

  it("replaces the result of the browser's own undo with the full text", () => {
    const harness = mount(`a ${URL} b`);
    edit(harness, "a  b", 2);
    const browserHistory = (display: string, inputType: string) => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setValue?.call(harness.textarea, display);
      fireEvent(harness.textarea, new InputEvent("input", { inputType, bubbles: true }));
    };

    // The browser's history holds the short form and puts it back as plain characters.
    browserHistory(`a ${SHORT} b`, "historyUndo");
    expect(harness.handle.getText()).toBe(`a ${URL} b`);
    expect(harness.onChangeText).toHaveBeenLastCalledWith(`a ${URL} b`);

    browserHistory("a  b", "historyRedo");
    expect(harness.onChangeText).toHaveBeenLastCalledWith("a  b");

    // With nothing of its own to redo, the editor keeps what it had.
    harness.onChangeText.mockClear();
    browserHistory("something else", "historyRedo");
    expect(harness.textarea.value).toBe("a  b");
    expect(harness.handle.getText()).toBe("a  b");
    expect(harness.onChangeText).not.toHaveBeenCalled();
  });

  it("keeps the key for the browser unless it is undo or redo", () => {
    const harness = mount("");
    edit(harness, "one two");
    const keyDown = (init: KeyboardEventInit) => fireEvent.keyDown(harness.textarea, init);
    expect(keyDown({ key: "z" })).toBe(true);
    expect(keyDown({ key: "z", metaKey: true })).toBe(true);
    expect(keyDown({ key: "z", ctrlKey: true, metaKey: true })).toBe(true);
    expect(keyDown({ key: "z", ctrlKey: true, altKey: true })).toBe(true);
    expect(keyDown({ key: "z", ctrlKey: true, isComposing: true })).toBe(true);
    expect(keyDown({ key: "y", ctrlKey: true, shiftKey: true })).toBe(true);
    expect(keyDown({ key: "a", ctrlKey: true })).toBe(true);
    expect(harness.textarea.value).toBe("one two");
  });

  it("has nothing to undo after its owner replaced or cleared the text", () => {
    const harness = mount("");
    edit(harness, "one two");
    act(() => harness.handle.replaceText("from the owner"));
    expect(fireEvent.keyDown(harness.textarea, { key: "z", ctrlKey: true })).toBe(false);
    expect(harness.textarea.value).toBe("from the owner");

    edit(harness, "from the owner, edited");
    act(() => harness.handle.reset());
    fireEvent.keyDown(harness.textarea, { key: "z", ctrlKey: true });
    expect(harness.textarea.value).toBe("");
  });
});
