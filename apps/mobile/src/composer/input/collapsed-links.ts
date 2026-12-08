/**
 * A long URL in the composer is shown with its middle replaced by one ellipsis. The editor holds
 * that display text; the draft, autocomplete and the message that is sent all use the full text.
 *
 * The head and tail on screen are the URL's own characters, so an edit there is the same edit in
 * the full text. Only the ellipsis stands for something else: removing it removes the hidden
 * middle with it.
 */

import {
  findLinks,
  MAX_FULL_URL_LENGTH,
  URL_ELLIPSIS as ELLIPSIS,
  URL_HEAD_LENGTH as HEAD_LENGTH,
  URL_TAIL_LENGTH as TAIL_LENGTH,
  type TextRange,
} from "@/utils/text-links";

export interface HiddenText {
  /** Where its ellipsis is in the display text. */
  index: number;
  content: string;
}

/** `display` with every `hidden` content put back in place of its ellipsis is `text`. */
export interface CollapsedText {
  text: string;
  display: string;
  hidden: readonly HiddenText[];
}

export type TextSelection = TextRange;

export function collapseLongUrls(text: string): CollapsedText {
  const hidden: HiddenText[] = [];
  let display = "";
  let consumed = 0;
  for (const link of findLinks(text)) {
    if (link.end - link.start <= MAX_FULL_URL_LENGTH) continue;
    const hiddenStart = link.start + HEAD_LENGTH;
    const hiddenEnd = link.end - TAIL_LENGTH;
    const content = text.slice(hiddenStart, hiddenEnd);
    display += text.slice(consumed, hiddenStart) + ELLIPSIS;
    hidden.push({ index: display.length - 1, content });
    consumed = hiddenEnd;
  }
  if (hidden.length === 0) return { text, display: text, hidden };
  return { text, display: display + text.slice(consumed), hidden };
}

function expand(display: string, hidden: readonly HiddenText[]): string {
  if (hidden.length === 0) return display;
  let text = "";
  let consumed = 0;
  for (const item of hidden) {
    text += display.slice(consumed, item.index) + item.content;
    consumed = item.index + 1;
  }
  return text + display.slice(consumed);
}

/** The full-text offset of a caret at `offset` in the display text. */
export function toTextOffset(view: CollapsedText, offset: number): number {
  let shift = 0;
  for (const item of view.hidden) {
    if (item.index >= offset) break;
    shift += item.content.length - 1;
  }
  return offset + shift;
}

/**
 * The display offset of a caret at `offset` in the full text. A caret inside a hidden middle has
 * nowhere to be, so it goes to the nearer side of the ellipsis.
 */
export function toDisplayOffset(view: CollapsedText, offset: number): number {
  let shift = 0;
  for (const item of view.hidden) {
    const hiddenStart = item.index + shift;
    if (offset <= hiddenStart) break;
    const into = offset - hiddenStart;
    if (into < item.content.length)
      return into * 2 < item.content.length ? item.index : item.index + 1;
    shift += item.content.length - 1;
  }
  return offset - shift;
}

/** Where each URL is in the display text, so the editor can mark it. */
export function findDisplayLinks(view: CollapsedText): TextRange[] {
  return findLinks(view.text).map((link) => ({
    start: toDisplayOffset(view, link.start),
    end: toDisplayOffset(view, link.end),
  }));
}

export function toTextSelection(view: CollapsedText, selection: TextSelection): TextSelection {
  return {
    start: toTextOffset(view, selection.start),
    end: toTextOffset(view, selection.end),
  };
}

export function toDisplaySelection(view: CollapsedText, selection: TextSelection): TextSelection {
  return {
    start: toDisplayOffset(view, selection.start),
    end: toDisplayOffset(view, selection.end),
  };
}

function commonPrefixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let length = 0;
  while (length < limit && a.charCodeAt(length) === b.charCodeAt(length)) length += 1;
  return length;
}

function commonSuffixLength(a: string, b: string, limit: number): number {
  let length = 0;
  while (
    length < limit &&
    a.charCodeAt(a.length - 1 - length) === b.charCodeAt(b.length - 1 - length)
  ) {
    length += 1;
  }
  return length;
}

/**
 * The view after the editor's content became `display`. Hidden text outside the edit keeps its
 * place; hidden text whose ellipsis the edit removed goes with it. The result describes what the
 * editor holds now, which is not always how `collapseLongUrls` would show the same text. An
 * ellipsis in new text is a plain character: nothing may bring a collapsed URL's display form
 * back into the editor, so copy, cut, drag and undo all work on the full text.
 *
 * Two URLs can look the same collapsed, and removing one of two equal runs leaves the same
 * display whichever went. `caret`, where the editor's caret is after the edit, says which: an
 * edit ends at the caret.
 */
export function applyDisplayChange(
  view: CollapsedText,
  display: string,
  caret?: number,
): CollapsedText {
  const previous = view.display;
  if (display === previous) return view;
  const limit = Math.min(previous.length, display.length);
  const longestPrefix = commonPrefixLength(previous, display);
  const longestSuffix = commonSuffixLength(previous, display, limit);
  let prefix = longestPrefix;
  let suffix = Math.min(longestSuffix, limit - longestPrefix);
  if (caret !== undefined) {
    const afterCaret = display.length - caret;
    if (afterCaret > suffix && afterCaret <= longestSuffix) {
      suffix = afterCaret;
      prefix = limit - afterCaret;
    }
  }
  const removedEnd = previous.length - suffix;
  const shift = display.length - previous.length;
  const hidden: HiddenText[] = [];
  for (const item of view.hidden) {
    if (item.index < prefix) hidden.push(item);
  }
  const removed = previous.slice(prefix, removedEnd);
  const inserted = display.slice(prefix, display.length - suffix);
  if (hasSameCharacters(removed, inserted)) {
    // The edit kept its ellipses in order, so the nth one put in is the nth one taken out.
    let from = prefix - 1;
    let to = prefix - 1;
    for (;;) {
      from = previous.indexOf(ELLIPSIS, from + 1);
      to = display.indexOf(ELLIPSIS, to + 1);
      if (from === -1 || from >= removedEnd) break;
      const item = view.hidden.find((candidate) => candidate.index === from);
      if (item) hidden.push({ index: to, content: item.content });
    }
  }
  for (const item of view.hidden) {
    if (item.index >= removedEnd) hidden.push({ index: item.index + shift, content: item.content });
  }
  return { text: expand(display, hidden), display, hidden };
}

/**
 * Whether an edit only rearranged or re-cased what it replaced, as transposing two characters or
 * upper-casing a selection does. Such an edit still has each ellipsis it took out, somewhere in
 * what it put in, and each keeps its hidden text; any other text that has an ellipsis in it is
 * new text. Changing case can change length (`ß` becomes `SS`), so the two are compared in both
 * cases.
 */
function hasSameCharacters(removed: string, inserted: string): boolean {
  if (!removed.includes(ELLIPSIS) || !inserted.includes(ELLIPSIS)) return false;
  const sorted = (text: string) => [...text].sort().join("");
  return (
    sorted(removed.toLowerCase()) === sorted(inserted.toLowerCase()) ||
    sorted(removed.toUpperCase()) === sorted(inserted.toUpperCase())
  );
}
