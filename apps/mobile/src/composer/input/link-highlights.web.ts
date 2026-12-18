import type { TextRange } from "@/utils/text-links";

/**
 * A textarea draws its text in one style, so the composer marks the URLs in a draft with a layer
 * over the textarea: it lays out the same text in the same box and draws it, each URL in link
 * colour on a chip, while the textarea's own glyphs are transparent. The textarea still holds
 * every character and owns the caret, the selection and each edit, so the URL stays plain text
 * that is edited in place. A draft without a URL has no layer; the textarea draws it itself.
 */
export interface LinkHighlights {
  /** Marks `links`, given as offsets into `text`, which is what the textarea holds now. */
  show(text: string, links: readonly TextRange[]): void;
  /** Takes up the textarea's style as it is now, and the colours to mark with. */
  refresh(colors: LinkColors): void;
  detach(): void;
}

export interface LinkColors {
  /** The URL's own characters. */
  text: string;
  /** The chip behind them. */
  chip: string;
}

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

  let linkColors = colors;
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

  // The offset the textarea shows can be set after the event that changed it: when an IME
  // replaces marked text the browser scrolls the textarea to the top while `input` runs and
  // then puts it back at the caret without dispatching `scroll`. Copy the offset again after
  // the browser has settled, before the next paint, so the layer never draws the old window.
  let frame: number | null = null;
  const settle = () => {
    if (!visible || frame !== null || typeof requestAnimationFrame !== "function") return;
    frame = requestAnimationFrame(() => {
      frame = null;
      place();
    });
  };

  const paint = (chip: HTMLElement) => {
    chip.style.color = linkColors.text;
    chip.style.backgroundColor = linkColors.chip;
    chip.style.boxShadow = `0 0 0 ${CHIP_REACH}px ${linkColors.chip}`;
  };

  const resizeObserver =
    typeof ResizeObserver === "function" ? new ResizeObserver(place) : undefined;
  resizeObserver?.observe(textArea);
  const follow = () => {
    layer.scrollTop = textArea.scrollTop;
    layer.scrollLeft = textArea.scrollLeft;
  };
  textArea.addEventListener("scroll", follow);
  // Moving the caret can scroll the textarea without an edit or a `scroll` reaching the layer.
  const followCaret = () => {
    if (document.activeElement === textArea) settle();
  };
  document.addEventListener("selectionchange", followCaret);

  return {
    show(text, links) {
      const key = `${links.map((link) => `${link.start}-${link.end}`).join(",")}:${text}`;
      if (key === shown) {
        place();
        settle();
        return;
      }
      shown = key;
      setVisible(links.length > 0);
      if (!visible) {
        layer.replaceChildren();
        return;
      }
      const nodes: Node[] = [];
      let consumed = 0;
      for (const link of links) {
        if (link.start > consumed) {
          nodes.push(document.createTextNode(text.slice(consumed, link.start)));
        }
        const chip = document.createElement("span");
        chip.textContent = text.slice(link.start, link.end);
        chip.style.borderRadius = `${CHIP_RADIUS}px`;
        chip.style.setProperty("box-decoration-break", "clone");
        chip.style.setProperty("-webkit-box-decoration-break", "clone");
        paint(chip);
        nodes.push(chip);
        consumed = link.end;
      }
      // A textarea gives a trailing line break a line of its own; a div does not without text on it.
      nodes.push(document.createTextNode(`${text.slice(consumed)}​`));
      layer.replaceChildren(...nodes);
      place();
      settle();
    },
    refresh(next) {
      if (next.text !== linkColors.text || next.chip !== linkColors.chip) {
        linkColors = next;
        for (const chip of layer.querySelectorAll("span")) paint(chip);
      }
      place();
      settle();
    },
    detach() {
      resizeObserver?.disconnect();
      textArea.removeEventListener("scroll", follow);
      document.removeEventListener("selectionchange", followCaret);
      if (frame !== null) cancelAnimationFrame(frame);
      layer.remove();
      textArea.style.webkitTextFillColor = "";
    },
  };
}
