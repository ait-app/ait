import type { TextRange } from "@/utils/text-links";

/**
 * A textarea draws its text in one style, so the composer marks the URLs in it from behind: a
 * layer under the textarea lays out the same text in the same box, invisible, and paints a chip
 * under each URL. The textarea keeps drawing every character itself, so a layer that is a pixel off
 * moves a chip, never the text.
 */
export interface LinkHighlights {
  /** Marks `links`, given as offsets into `display`, which is what the textarea holds now. */
  show(display: string, links: readonly TextRange[]): void;
  setColor(color: string): void;
  detach(): void;
}

/** What decides where the textarea puts each character. */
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
  "letterSpacing",
  "wordSpacing",
  "lineHeight",
  "textAlign",
  "textIndent",
  "textTransform",
  "tabSize",
  "direction",
  "wordBreak",
  "overflowWrap",
] as const;

/** How far a chip reaches past its text on each side, without moving the text. */
const CHIP_REACH = 2;
const CHIP_RADIUS = 4;

export function attachLinkHighlights(textArea: HTMLTextAreaElement, color: string): LinkHighlights {
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.dataset.composerLinkHighlights = "";
  Object.assign(layer.style, {
    position: "absolute",
    display: "none",
    overflow: "hidden",
    pointerEvents: "none",
    userSelect: "none",
    color: "transparent",
    whiteSpace: "pre-wrap",
    boxSizing: "border-box",
    margin: "0",
    border: "0",
  } satisfies Partial<CSSStyleDeclaration>);
  textArea.parentNode?.insertBefore(layer, textArea);
  // Positioned, the textarea paints after the layer that comes before it.
  const raisedTextArea = getComputedStyle(textArea).position === "static";
  if (raisedTextArea) textArea.style.position = "relative";

  let chipColor = color;
  let visible = false;
  let shown = "";

  const place = () => {
    if (!visible) return;
    const style = getComputedStyle(textArea);
    for (const property of MIRRORED_PROPERTIES) layer.style[property] = style[property];
    // The client box leaves out the border and a scrollbar, so lines wrap at the same width.
    layer.style.left = `${textArea.offsetLeft + textArea.clientLeft}px`;
    layer.style.top = `${textArea.offsetTop + textArea.clientTop}px`;
    layer.style.width = `${textArea.clientWidth}px`;
    layer.style.height = `${textArea.clientHeight}px`;
    layer.scrollTop = textArea.scrollTop;
    layer.scrollLeft = textArea.scrollLeft;
  };

  const paint = (chip: HTMLElement) => {
    chip.style.backgroundColor = chipColor;
    chip.style.boxShadow = `0 0 0 ${CHIP_REACH}px ${chipColor}`;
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
    show(display, links) {
      const key = `${links.map((link) => `${link.start}-${link.end}`).join(",")}:${display}`;
      if (key === shown) {
        place();
        return;
      }
      shown = key;
      visible = links.length > 0;
      layer.style.display = visible ? "block" : "none";
      if (!visible) {
        layer.replaceChildren();
        return;
      }
      const nodes: Node[] = [];
      let consumed = 0;
      for (const link of links) {
        if (link.start > consumed) {
          nodes.push(document.createTextNode(display.slice(consumed, link.start)));
        }
        const chip = document.createElement("span");
        chip.textContent = display.slice(link.start, link.end);
        chip.style.borderRadius = `${CHIP_RADIUS}px`;
        chip.style.setProperty("box-decoration-break", "clone");
        chip.style.setProperty("-webkit-box-decoration-break", "clone");
        paint(chip);
        nodes.push(chip);
        consumed = link.end;
      }
      // A textarea gives a trailing line break a line of its own; a div does not without text on it.
      nodes.push(document.createTextNode(`${display.slice(consumed)}​`));
      layer.replaceChildren(...nodes);
      place();
    },
    setColor(next) {
      chipColor = next;
      for (const chip of layer.querySelectorAll("span")) paint(chip);
    },
    detach() {
      resizeObserver?.disconnect();
      textArea.removeEventListener("scroll", follow);
      layer.remove();
      if (raisedTextArea) textArea.style.position = "";
    },
  };
}
