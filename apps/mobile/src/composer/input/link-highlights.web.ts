import { draftMarks, type DraftMark } from "@/utils/message-markdown";
import type { Theme } from "@/styles/theme";

/**
 * Paint Markdown and links over the textarea, without changing the font, spacing or
 * source text. The textarea owns editing, selection, the caret and the clipboard.
 */
export interface LinkHighlights {
  show(text: string): void;
  refresh(colors: LinkColors): void;
  detach(): void;
}

export interface LinkColors {
  text: string;
  chip: string;
  syntax?: Theme["colors"]["syntax"];
}

const roles = {
  heading: "heading",
  emphasis: "definition",
  code: "string",
  marker: "keyword",
  link: "link",
} as const;

/** What decides where the textarea puts each character, and how it draws it. */
export const MIRRORED_PROPERTIES = [
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "fontFamily",
  "fontSize",
  "fontStyle",
  "fontWeight",
  "fontVariant",
  "fontStretch",
  "fontFeatureSettings",
  "fontVariationSettings",
  "fontKerning",
  "fontOpticalSizing",
  "textRendering",
  "letterSpacing",
  "wordSpacing",
  "lineHeight",
  "textAlign",
  "textIndent",
  "textTransform",
  "tabSize",
  "direction",
  "unicodeBidi",
  "wordBreak",
  "overflowWrap",
] as const;

/** How far a chip reaches past its text on each side, without moving the text. */
const CHIP_REACH = 2;
const CHIP_RADIUS = 4;

/**
 * The width the textarea wraps its lines in, padding included. `clientWidth` is that width rounded
 * to a whole pixel, and half a pixel is enough to break a line somewhere else, so where no
 * scrollbar takes part of the box the width comes from the box itself.
 */
function wrapWidth(textArea: HTMLTextAreaElement, style: CSSStyleDeclaration): number {
  const box = Number.parseFloat(style.width);
  if (!Number.isFinite(box) || style.boxSizing !== "border-box") return textArea.clientWidth;
  const inner =
    box - Number.parseFloat(style.borderLeftWidth) - Number.parseFloat(style.borderRightWidth);
  return Math.abs(inner - textArea.clientWidth) < 1 ? inner : textArea.clientWidth;
}

export function attachLinkHighlights(
  textArea: HTMLTextAreaElement,
  colors: LinkColors,
): LinkHighlights {
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.dataset.composerLinkHighlights = "";
  Object.assign(layer.style, {
    position: "absolute",
    display: "none",
    overflow: "hidden",
    pointerEvents: "none",
    userSelect: "none",
    whiteSpace: "pre-wrap",
    boxSizing: "border-box",
    margin: "0",
    border: "0",
  } satisfies Partial<CSSStyleDeclaration>);
  // After the textarea, the layer paints over it: its text over the selection, as text is drawn.
  textArea.parentNode?.insertBefore(layer, textArea.nextSibling);

  let palette = colors;
  let visible = false;
  let shown = "";

  /** Hands the drawing of the text to the layer, or back to the textarea. */
  const setVisible = (next: boolean) => {
    visible = next;
    layer.style.display = next ? "block" : "none";
    // The fill is what draws a glyph; `color` stays, and with it the caret.
    textArea.style.webkitTextFillColor = next ? "transparent" : "";
  };

  const place = () => {
    if (!visible) return;
    const style = getComputedStyle(textArea);
    for (const property of MIRRORED_PROPERTIES) layer.style[property] = style[property];
    layer.style.color = style.color;
    // The client box leaves out the border and a scrollbar, so lines wrap at the same width.
    layer.style.left = `${textArea.offsetLeft + textArea.clientLeft}px`;
    layer.style.top = `${textArea.offsetTop + textArea.clientTop}px`;
    layer.style.width = `${wrapWidth(textArea, style)}px`;
    layer.style.height = `${textArea.clientHeight}px`;
    layer.scrollTop = textArea.scrollTop;
    layer.scrollLeft = textArea.scrollLeft;
  };

  const paint = (span: HTMLElement, kind: DraftMark["kind"]) => {
    if (kind === "url") {
      span.style.color = palette.text;
      span.style.backgroundColor = palette.chip;
      span.style.boxShadow = `0 0 0 ${CHIP_REACH}px ${palette.chip}`;
      span.style.borderRadius = `${CHIP_RADIUS}px`;
      span.style.setProperty("box-decoration-break", "clone");
      span.style.setProperty("-webkit-box-decoration-break", "clone");
    } else {
      span.style.color = palette.syntax?.[roles[kind]] ?? palette.text;
      if (kind === "code") span.style.backgroundColor = palette.chip;
    }
  };

  const resizeObserver =
    typeof ResizeObserver === "function" ? new ResizeObserver(place) : undefined;
  resizeObserver?.observe(textArea);
  const follow = () => {
    layer.scrollTop = textArea.scrollTop;
    layer.scrollLeft = textArea.scrollLeft;
  };
  textArea.addEventListener("scroll", follow);

  return {
    show(text) {
      if (text === shown) {
        place();
        return;
      }
      shown = text;
      const marks = draftMarks(text);
      setVisible(marks.length > 0);
      if (!visible) {
        layer.replaceChildren();
        return;
      }
      const nodes: Node[] = [];
      let consumed = 0;
      for (const { start, end, kind } of marks) {
        if (start > consumed) nodes.push(document.createTextNode(text.slice(consumed, start)));
        const span = document.createElement("span");
        span.dataset.draftMark = kind;
        span.textContent = text.slice(start, end);
        paint(span, kind);
        nodes.push(span);
        consumed = end;
      }
      // A textarea gives a trailing line break a line of its own; a div does not without text on it.
      nodes.push(document.createTextNode(`${text.slice(consumed)}​`));
      layer.replaceChildren(...nodes);
      place();
    },
    refresh(next) {
      if (
        next.text !== palette.text ||
        next.chip !== palette.chip ||
        next.syntax !== palette.syntax
      ) {
        palette = next;
        for (const span of layer.querySelectorAll("span")) {
          paint(span, span.dataset.draftMark as DraftMark["kind"]);
        }
      }
      place();
    },
    detach() {
      resizeObserver?.disconnect();
      textArea.removeEventListener("scroll", follow);
      layer.remove();
      textArea.style.webkitTextFillColor = "";
    },
  };
}
