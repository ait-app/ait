import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { cdp, userEvent } from "vitest/browser";
import { afterEach, describe, expect, it } from "vitest";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { LinkTextInput } from "./link-text-input.web";

const URL = "https://example.com/reports/2026/quarter-4/regional/sales-by-team/summary.html#q4";
const LINK_COLOR = "rgb(1, 120, 3)";
const CHIP_COLOR = "rgb(200, 230, 210)";
const TEXT_COLOR = "rgb(20, 20, 30)";
const TRANSPARENT = "rgba(0, 0, 0, 0)";

// The editor's undo is the browser's own, on the platform's own key.
const MOD = /Mac/i.test(navigator.userAgent) ? "Meta" : "Control";
const UNDO = `{${MOD}>}z{/${MOD}}`;
const REDO = `{${MOD}>}{Shift>}z{/Shift}{/${MOD}}`;

interface Mounted {
  root: Root;
  container: HTMLDivElement;
  textarea: HTMLTextAreaElement;
  handle: EditingTextInputHandle;
  changes: string[];
}

const mounted: Mounted[] = [];

function mount(
  initialValue = "",
  extra: Partial<React.ComponentProps<typeof LinkTextInput>> = {},
): Mounted {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const ref = React.createRef<EditingTextInputHandle>();
  const changes: string[] = [];
  act(() => {
    root.render(
      <LinkTextInput
        ref={ref}
        initialValue={initialValue}
        marksLinks
        linkColor={LINK_COLOR}
        linkChipColor={CHIP_COLOR}
        multiline
        onChangeText={(text) => changes.push(text)}
        {...extra}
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

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function layerOf(editor: Mounted): HTMLElement | null {
  const layer = editor.container.querySelector<HTMLElement>("[data-composer-link-highlights]");
  return layer && layer.style.display !== "none" ? layer : null;
}

/** The URLs the layer draws now. */
function marks(editor: Mounted): HTMLElement[] {
  return [...(layerOf(editor)?.querySelectorAll("span") ?? [])];
}

/** Where `before` ends on the textarea's first line: where the next character starts. */
function firstLineOffset(textarea: HTMLTextAreaElement, before: string): number {
  const style = getComputedStyle(textarea);
  const context = document.createElement("canvas").getContext("2d");
  if (!context) throw new Error("no canvas to measure text with");
  context.font = style.font;
  const box = textarea.getBoundingClientRect();
  return (
    box.left +
    textarea.clientLeft +
    Number.parseFloat(style.paddingLeft) +
    context.measureText(before).width
  );
}

afterEach(() => {
  for (const editor of mounted.splice(0)) {
    act(() => editor.root.unmount());
    editor.container.remove();
  }
});

describe("LinkTextInput in a browser", () => {
  it("keeps every character of a pasted URL and edits it in place", async () => {
    const editor = mount();
    await userEvent.keyboard("read ");
    paste(URL);
    expect(editor.textarea.value).toBe(`read ${URL}`);
    expect(editor.textarea.selectionStart).toBe(5 + URL.length);

    await userEvent.keyboard(" now");
    expect(editor.textarea.value).toBe(`read ${URL} now`);
    expect(editor.changes.at(-1)).toBe(`read ${URL} now`);

    // The middle of the URL is on screen and takes the caret like any other text.
    const middle = 5 + URL.indexOf("/regional");
    editor.textarea.setSelectionRange(middle, middle + "/regional".length);
    await userEvent.keyboard("/global");
    const edited = `read ${URL.replace("/regional", "/global")} now`;
    expect(editor.textarea.value).toBe(edited);
    expect(editor.handle.getText()).toBe(edited);
    expect(editor.changes.at(-1)).toBe(edited);
    expect(marks(editor).map((mark) => mark.textContent)).toEqual([edited.slice(5, -4)]);
  });

  it("undoes and redoes with the browser's own history, and the marks follow", async () => {
    const editor = mount("read ");
    paste(URL);
    expect(marks(editor).map((mark) => mark.textContent)).toEqual([URL]);

    await userEvent.keyboard(UNDO);
    expect(editor.textarea.value).toBe("read ");
    expect(editor.changes.at(-1)).toBe("read ");
    expect(marks(editor)).toEqual([]);

    await userEvent.keyboard(REDO);
    expect(editor.textarea.value).toBe(`read ${URL}`);
    expect(editor.changes.at(-1)).toBe(`read ${URL}`);
    expect(marks(editor).map((mark) => mark.textContent)).toEqual([URL]);
  });
});

describe("LinkTextInput link marks", () => {
  const style = { width: 900, padding: 8, color: TEXT_COLOR };

  it("draws each URL in link colour on a chip, where the textarea puts it", async () => {
    const editor = mount("", { style });
    await userEvent.keyboard("read ");
    paste(URL);
    await userEvent.keyboard(" and https://a.io/b.");

    const [long, short] = marks(editor);
    expect(long.textContent).toBe(URL);
    expect(short.textContent).toBe("https://a.io/b");
    expect(getComputedStyle(long).color).toBe(LINK_COLOR);
    expect(getComputedStyle(long).backgroundColor).toBe(CHIP_COLOR);
    const mark = long.getBoundingClientRect();
    expect(mark.left).toBeCloseTo(firstLineOffset(editor.textarea, "read "), 0);
    expect(mark.right).toBeCloseTo(firstLineOffset(editor.textarea, `read ${URL}`), 0);
    const line = editor.textarea.getBoundingClientRect();
    expect(mark.top).toBeGreaterThanOrEqual(line.top);
    expect(mark.bottom).toBeLessThanOrEqual(line.bottom);

    // The layer draws the text; the textarea keeps the caret's colour and draws no glyph over it.
    const layer = long.parentElement as HTMLElement;
    expect(layer.previousElementSibling).toBe(editor.textarea);
    expect(getComputedStyle(layer).pointerEvents).toBe("none");
    expect(getComputedStyle(layer).color).toBe(TEXT_COLOR);
    expect(getComputedStyle(editor.textarea).color).toBe(TEXT_COLOR);
    expect(getComputedStyle(editor.textarea).webkitTextFillColor).toBe(TRANSPARENT);
    // Each paragraph of the draft takes its own direction, in the layer as in the textarea.
    expect(getComputedStyle(editor.textarea).unicodeBidi).toBe("plaintext");
    expect(getComputedStyle(layer).unicodeBidi).toBe("plaintext");
  });

  it("wraps at the textarea's width to the fraction of a pixel", () => {
    const editor = mount(URL, { style: { width: 300.5, padding: 8, color: TEXT_COLOR } });
    const layer = layerOf(editor);
    if (!layer) throw new Error("the URL was not marked");
    expect(editor.textarea.getBoundingClientRect().width).toBeCloseTo(300.5, 2);
    expect(layer.getBoundingClientRect().width).toBeCloseTo(300.5, 2);
  });

  it("wraps a URL that is wider than the editor where the textarea wraps it", () => {
    const editor = mount(`read ${URL} and ${URL}?page=2 then stop`, {
      style: { width: 260, padding: 8, height: 400, lineHeight: 20, color: TEXT_COLOR },
    });
    const layer = layerOf(editor);
    if (!layer) throw new Error("the URLs were not marked");
    const lineHeight = Number.parseFloat(getComputedStyle(editor.textarea).lineHeight);
    // Auto height gives the layer's own content box: as many lines as the textarea scrolls over.
    const boxHeight = layer.style.height;
    layer.style.height = "auto";
    const layerLines = Math.round(layer.getBoundingClientRect().height / lineHeight);
    layer.style.height = boxHeight;
    editor.textarea.style.height = "0px";
    const textareaLines = Math.round(editor.textarea.scrollHeight / lineHeight);
    expect(layerLines).toBeGreaterThan(4);
    expect(layerLines).toBe(textareaLines);
  });

  it("moves the marks with an edit and hands the text back with the last URL", async () => {
    const editor = mount(`x ${URL}`, { style });
    editor.textarea.setSelectionRange(0, 0);
    await userEvent.keyboard("wide words ");
    expect(marks(editor)[0].getBoundingClientRect().left).toBeCloseTo(
      firstLineOffset(editor.textarea, "wide words x "),
      0,
    );

    editor.handle.replaceText("nothing to mark");
    expect(marks(editor)).toEqual([]);
    expect(getComputedStyle(editor.textarea).webkitTextFillColor).toBe(TEXT_COLOR);
    editor.handle.replaceText(`again ${URL}`);
    expect(marks(editor).map((mark) => mark.textContent)).toEqual([URL]);
    expect(getComputedStyle(editor.textarea).webkitTextFillColor).toBe(TRANSPARENT);
    editor.handle.reset();
    expect(marks(editor)).toEqual([]);
    expect(getComputedStyle(editor.textarea).webkitTextFillColor).toBe(TEXT_COLOR);
  });

  it("scrolls the marks with the text", () => {
    const lines = Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n");
    const editor = mount(`${lines}\n${URL}`, { style: { height: 80 } });
    editor.textarea.scrollTop = editor.textarea.scrollHeight;
    editor.textarea.dispatchEvent(new Event("scroll"));
    const layer = marks(editor)[0].parentElement as HTMLElement;
    expect(layer.scrollTop).toBe(editor.textarea.scrollTop);
    expect(layer.scrollTop).toBeGreaterThan(0);
  });

  it("keeps the marks scrolled with the textarea while an IME composition grows", async () => {
    const editor = mount(`${URL}\n\n`, {
      style: {
        width: 500,
        height: 63,
        padding: 0,
        fontSize: 15,
        lineHeight: 21,
        color: TEXT_COLOR,
      },
    });
    editor.textarea.setSelectionRange(editor.textarea.value.length, editor.textarea.value.length);
    const sentence =
      "你用我的Ego Lite浏览器去看一下这篇文章，你把这个里边的几个插图都拿出来，就是那个流程图和演示图一类的插图。然后你来思考一下，怎样写一个skill能让以后我的模型可以做出类似的草图呢？".repeat(
        2,
      );
    const composed = sentence.slice(0, 168);
    for (let end = 14; end <= composed.length; end += 14) {
      const text = composed.slice(0, end);
      await cdp().send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
      await nextFrame();
    }
    await nextFrame();

    const layer = layerOf(editor);
    if (!layer) throw new Error("the URLs were not marked during composition");
    const offset = editor.textarea.scrollTop;
    expect(editor.textarea.value).toContain(composed);
    expect(offset).toBeGreaterThan(0);
    expect(layer.scrollTop).toBe(offset);

    await cdp().send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
  });

  it("marks nothing in an editor whose text is not prose", () => {
    const editor = mount(URL, { marksLinks: false });
    expect(editor.container.querySelector("[data-composer-link-highlights]")).toBeNull();
    expect(editor.textarea.value).toBe(URL);
  });
});
