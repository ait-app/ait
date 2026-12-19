/**
 * URLs in text someone typed: the composer's draft and the user's own messages. Both find each
 * URL the same way. The composer shows it whole; a message shortens a long one to its head and tail.
 */

/**
 * The characters a URL may hold: RFC 3986's unreserved, reserved and percent characters.
 * ASCII only, so text written right after a URL without a space, such as Chinese prose or
 * full-width punctuation, stays outside it. Non-ASCII in a URL must be percent-encoded.
 */
export const URL_CHARACTER = String.raw`[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]`;
const URL_PATTERN = new RegExp(String.raw`https?://${URL_CHARACTER}+`, "gi");
/** A URL longer than this is shortened to `URL_HEAD_LENGTH + 1 + URL_TAIL_LENGTH` characters. */
export const MAX_FULL_URL_LENGTH = 64;
export const URL_HEAD_LENGTH = 32;
export const URL_TAIL_LENGTH = 16;
export const URL_ELLIPSIS = "…";

export interface TextRange {
  start: number;
  end: number;
}

/** Punctuation that ends a sentence more often than it ends a URL. */
const TRAILING_PUNCTUATION = /[.,;:!?'*]+$/;

/**
 * Where each URL is in `text`. A sentence's closing punctuation, and a closing parenthesis the
 * URL never opened, stay outside it: "(see https://example.com/a)." marks `https://example.com/a`.
 */
export function findLinks(text: string): TextRange[] {
  const links: TextRange[] = [];
  for (const match of text.matchAll(URL_PATTERN)) {
    const url = trimTrailing(match[0]);
    if (url.length > "https://".length) {
      links.push({ start: match.index, end: match.index + url.length });
    }
  }
  return links;
}

function trimTrailing(url: string): string {
  let trimmed = url;
  for (;;) {
    const next = trimmed.replace(TRAILING_PUNCTUATION, "");
    const unbalanced =
      next.endsWith(")") && count(next, "(") < count(next, ")") ? next.slice(0, -1) : next;
    if (unbalanced === trimmed) return trimmed;
    trimmed = unbalanced;
  }
}

function count(text: string, character: string): number {
  let total = 0;
  for (const each of text) if (each === character) total += 1;
  return total;
}

/** `url` with its middle replaced by one ellipsis when it is too long to read at a glance. */
export function shortenUrl(url: string): string {
  if (url.length <= MAX_FULL_URL_LENGTH) return url;
  return url.slice(0, URL_HEAD_LENGTH) + URL_ELLIPSIS + url.slice(url.length - URL_TAIL_LENGTH);
}
