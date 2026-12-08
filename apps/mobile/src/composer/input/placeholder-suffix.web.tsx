import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { MIRRORED_PROPERTIES } from "./link-highlights.web";
import type { PlaceholderSuffixProps } from "./placeholder-suffix";

/** Where the suffix sits, in the box the textarea is positioned in: one line of the placeholder. */
interface Placement {
  left: number;
  top: number;
  height: number;
}

function samePlacement(a: Placement | null, b: Placement | null): boolean {
  if (!a || !b) return a === b;
  return a.left === b.left && a.top === b.top && a.height === b.height;
}

/**
 * Lays the placeholder out again the way the textarea does and puts the suffix right after its
 * last character. Null where the suffix would leave that line or the visible box, or where the
 * text does not end on the right.
 */
function placeAfterPlaceholder(
  textArea: HTMLElement,
  suffix: HTMLElement,
  placeholder: string,
): Placement | null {
  const style = getComputedStyle(textArea);
  const lineHeight = parseFloat(style.lineHeight);
  const width = textArea.clientWidth;
  if (!(lineHeight > 0) || width <= 0 || style.direction === "rtl") return null;
  // Both are positioned against the same box, or the textarea's offsets do not apply.
  if (textArea.offsetParent === null || textArea.offsetParent !== suffix.offsetParent) return null;

  const mirror = document.createElement("div");
  for (const property of MIRRORED_PROPERTIES) mirror.style[property] = style[property];
  // The client box leaves out the border and a scrollbar, so lines wrap at the same width.
  Object.assign(mirror.style, {
    position: "absolute",
    top: "0",
    left: "0",
    visibility: "hidden",
    whiteSpace: "pre-wrap",
    boxSizing: "border-box",
    width: `${width}px`,
    margin: "0",
    border: "0",
  } satisfies Partial<CSSStyleDeclaration>);
  const end = document.createElement("span");
  mirror.append(placeholder, end);
  document.body.append(mirror);
  const box = mirror.getBoundingClientRect();
  const mark = end.getBoundingClientRect();
  mirror.remove();

  const paddingTop = parseFloat(style.paddingTop) || 0;
  const paddingRight = parseFloat(style.paddingRight) || 0;
  const x = mark.left - box.left;
  const line = Math.floor((mark.top + mark.height / 2 - box.top - paddingTop) / lineHeight);
  const top = paddingTop + line * lineHeight;
  if (x + suffix.offsetWidth > width - paddingRight) return null;
  if (top + lineHeight > textArea.clientHeight) return null;
  return {
    left: textArea.offsetLeft + textArea.clientLeft + x,
    top: textArea.offsetTop + textArea.clientTop + top,
    height: lineHeight,
  };
}

/**
 * Draws its children on the placeholder's last line, right after its last character, as the
 * next word would be. The textarea keeps drawing the placeholder itself, so a measurement a pixel
 * off moves the suffix, never the text; where the suffix does not fit there it is not shown.
 */
export function PlaceholderSuffix({ textArea, placeholder, children }: PlaceholderSuffixProps) {
  const suffixRef = useRef<View | null>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);
  // Text being composed hides the placeholder before the editor reports any text.
  const [composing, setComposing] = useState(false);

  useEffect(() => {
    if (!textArea) return;
    const start = () => setComposing(true);
    const end = () => setComposing(false);
    textArea.addEventListener("compositionstart", start);
    textArea.addEventListener("compositionend", end);
    return () => {
      textArea.removeEventListener("compositionstart", start);
      textArea.removeEventListener("compositionend", end);
    };
  }, [textArea]);

  useLayoutEffect(() => {
    const suffix = suffixRef.current as unknown as HTMLElement | null;
    if (!textArea || !suffix) return;
    const place = () => {
      const next = placeAfterPlaceholder(textArea, suffix, placeholder);
      setPlacement((current) => (samePlacement(current, next) ? current : next));
    };
    place();
    // A new width rewraps the placeholder; a new height shows more or fewer of its lines.
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(place);
    observer.observe(textArea);
    return () => observer.disconnect();
  }, [textArea, placeholder, composing]);

  if (composing) return null;
  return (
    <View
      ref={suffixRef}
      pointerEvents="none"
      aria-hidden
      style={placement ? [styles.placed, placement] : styles.unplaced}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  // Measured at the start of the box, where it cannot reach past it, until it has a place.
  unplaced: { position: "absolute", left: 0, top: 0, opacity: 0 },
  placed: { position: "absolute", justifyContent: "center" },
});
