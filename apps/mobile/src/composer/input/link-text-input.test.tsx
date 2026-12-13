/** @vitest-environment jsdom */
import React, { createRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { darkTheme, lightTheme } from "@/styles/theme";
import { LinkTextInput } from "./link-text-input.web";
import type { LinkTextInputProps } from "./link-text-input.types";

const URL = "https://example.com/reports/2026/quarter-4/regional/sales-by-team/summary.html#q4";
const LINK_COLOR = "rgb(1, 2, 3)";
const CHIP_COLOR = "rgb(4, 5, 6)";

interface Harness {
  handle: EditingTextInputHandle;
  textarea: HTMLTextAreaElement;
  onChangeText: ReturnType<typeof vi.fn>;
  rerender(extra: Partial<LinkTextInputProps>): void;
  unmount(): void;
}

function mount(initialValue = "", extra: Partial<LinkTextInputProps> = {}): Harness {
  const ref = createRef<EditingTextInputHandle>();
  const onChangeText = vi.fn();
  const editor = (props: Partial<LinkTextInputProps>) => (
    <LinkTextInput
      ref={ref}
      initialValue={initialValue}
      marksLinks
      linkColor={LINK_COLOR}
      linkChipColor={CHIP_COLOR}
      multiline
      onChangeText={onChangeText}
      {...props}
    />
  );
  const view = render(editor(extra));
  if (!ref.current) throw new Error("the editor did not expose its handle");
  return {
    handle: ref.current,
    textarea: screen.getByRole("textbox") as HTMLTextAreaElement,
    onChangeText,
    rerender: (next) => view.rerender(editor({ ...extra, ...next })),
    unmount: view.unmount,
  };
}

/** The textarea's content becomes `text` with the caret at `caret`, as after a user edit. */
function edit(harness: Harness, text: string, caret = text.length): void {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (!setValue) throw new Error("the textarea value setter is unavailable");
  setValue.call(harness.textarea, text);
  harness.textarea.setSelectionRange(caret, caret);
  fireEvent.input(harness.textarea);
}

function layer(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-composer-link-highlights]");
}

/** The URLs the layer draws now. */
function marks(): HTMLElement[] {
  const element = layer();
  if (!element || element.style.display === "none") return [];
  return [...element.querySelectorAll("span")];
}

afterEach(cleanup);

describe("LinkTextInput", () => {
  it("updates the draft palette without changing the text or selection", () => {
    const text = "**bold** and `code`";
    const harness = mount(text, { syntaxColors: lightTheme.colors.syntax });
    harness.textarea.setSelectionRange(2, 6);
    const [bold, code] = marks();
    expect(bold.style.color).not.toBe(code.style.color);
    expect(code.style.backgroundColor).toBe(CHIP_COLOR);
    const previousColor = bold.style.color;
    harness.rerender({ syntaxColors: darkTheme.colors.syntax });
    expect(bold.style.color).not.toBe(previousColor);
    expect(harness.textarea.value).toBe(text);
    expect([harness.textarea.selectionStart, harness.textarea.selectionEnd]).toEqual([2, 6]);
  });

  it("shows every character of a long URL and lets it be edited in place", () => {
    const harness = mount(`read ${URL} now`);
    expect(harness.textarea.value).toBe(`read ${URL} now`);
    expect(harness.handle.getText()).toBe(`read ${URL} now`);

    const middle = 5 + URL.indexOf("/regional");
    const edited = `read ${URL.replace("/regional", "/global")} now`;
    edit(harness, edited, middle + "/global".length);
    expect(harness.textarea.value).toBe(edited);
    expect(harness.onChangeText).toHaveBeenLastCalledWith(edited);
    expect(harness.textarea.selectionStart).toBe(middle + "/global".length);
  });

  it("draws each URL in link colour on a chip, and the words around it as they were", () => {
    const harness = mount(`read ${URL} and https://a.io/b.`);
    harness.textarea.style.color = "rgb(7, 8, 9)";
    edit(harness, `read ${URL} and https://a.io/b. `);

    const [long, short] = marks();
    expect(long.textContent).toBe(URL);
    expect(short.textContent).toBe("https://a.io/b");
    expect(long.style.color).toBe(LINK_COLOR);
    expect(long.style.backgroundColor).toBe(CHIP_COLOR);
    // The layer draws all of the text, so the textarea's own glyphs are not drawn twice.
    expect(layer()?.textContent).toBe(`read ${URL} and https://a.io/b. ​`);
    expect(layer()?.style.color).toBe("rgb(7, 8, 9)");
    expect(harness.textarea.style.webkitTextFillColor).toBe("transparent");
    expect(layer()?.previousElementSibling).toBe(harness.textarea);
  });

  it("marks a URL as it is typed and stops once it is gone", () => {
    const harness = mount("see ");
    expect(marks()).toEqual([]);
    expect(harness.textarea.style.webkitTextFillColor).toBe("");

    edit(harness, "see https://a.io/b");
    expect(marks().map((mark) => mark.textContent)).toEqual(["https://a.io/b"]);
    expect(harness.textarea.style.webkitTextFillColor).toBe("transparent");

    edit(harness, "see ");
    expect(marks()).toEqual([]);
    expect(harness.textarea.style.webkitTextFillColor).toBe("");
  });

  it("marks text that is still being composed", () => {
    const harness = mount("");
    fireEvent.compositionStart(harness.textarea);
    edit(harness, "https://a.io/ni");
    expect(harness.onChangeText).not.toHaveBeenCalled();
    expect(marks().map((mark) => mark.textContent)).toEqual(["https://a.io/ni"]);
    expect(harness.handle.getText()).toBe("https://a.io/ni");

    edit(harness, "https://a.io/你");
    fireEvent.compositionEnd(harness.textarea);
    expect(harness.onChangeText).toHaveBeenLastCalledWith("https://a.io/你");
    expect(marks().map((mark) => mark.textContent)).toEqual(["https://a.io/"]);
  });

  it("marks the text its owner puts in, with the selection where the owner said", () => {
    const harness = mount("old");
    act(() => harness.handle.replaceText(`${URL} done`, { start: 3, end: URL.length }));
    expect(harness.textarea.value).toBe(`${URL} done`);
    expect(harness.textarea.selectionStart).toBe(3);
    expect(harness.textarea.selectionEnd).toBe(URL.length);
    expect(marks().map((mark) => mark.textContent)).toEqual([URL]);
    expect(harness.onChangeText).not.toHaveBeenCalled();

    act(() => harness.handle.setSelection({ start: 1, end: 2 }));
    expect(harness.textarea.selectionStart).toBe(1);
    expect(harness.textarea.selectionEnd).toBe(2);

    act(() => harness.handle.reset());
    expect(harness.textarea.value).toBe("");
    expect(harness.handle.getText()).toBe("");
    expect(marks()).toEqual([]);
    expect(harness.textarea.style.webkitTextFillColor).toBe("");
  });

  it("repaints the marks in a new theme's colours", () => {
    const harness = mount(URL);
    harness.textarea.style.color = "rgb(9, 9, 9)";
    harness.rerender({ linkColor: "rgb(10, 20, 30)", linkChipColor: "rgb(40, 50, 60)" });
    const [mark] = marks();
    expect(mark.style.color).toBe("rgb(10, 20, 30)");
    expect(mark.style.backgroundColor).toBe("rgb(40, 50, 60)");
    expect(layer()?.style.color).toBe("rgb(9, 9, 9)");
  });

  it("takes up a new text style that changes neither the text nor the colours", () => {
    const harness = mount(URL);
    harness.textarea.style.fontSize = "19px";
    harness.textarea.style.fontFamily = "serif";
    harness.rerender({});
    expect(layer()?.style.fontSize).toBe("19px");
    expect(layer()?.style.fontFamily).toBe("serif");
    expect(marks()[0].style.color).toBe(LINK_COLOR);
  });

  it("gives the text back to the textarea when it unmounts", () => {
    const harness = mount(URL);
    const textarea = harness.textarea;
    expect(layer()).not.toBeNull();
    harness.unmount();
    expect(layer()).toBeNull();
    expect(textarea.style.webkitTextFillColor).toBe("");
  });

  it("marks nothing in an editor whose text is not prose, or that has no colours to mark with", () => {
    const argv = mount(`curl ${URL}`, { marksLinks: false });
    expect(argv.textarea.value).toBe(`curl ${URL}`);
    expect(layer()).toBeNull();
    edit(argv, `curl ${URL} -o out`);
    expect(argv.onChangeText).toHaveBeenLastCalledWith(`curl ${URL} -o out`);
    act(() => argv.handle.replaceText(URL));
    expect(layer()).toBeNull();
    cleanup();

    mount(URL, { linkColor: undefined });
    expect(layer()).toBeNull();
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
