import { normalizeCjkEmphasis } from "@/components/markdown/cjk-emphasis";
import { mathSpans } from "@/components/markdown/latex";
import { createMarkdownParser } from "./markdown-parser";
import { findLinks } from "./text-links";

const parser = createMarkdownParser({ linkify: false });

/** Keep plain messages on LinkedText so bare URLs retain their existing chips. */
export function hasMessageMarkdown(text: string): boolean {
  if (!/[#*_`~[<>|$\\]|^(?: {4}|\t| {0,3}(?:[-+=]|\d+[.)]))/m.test(text)) return false;

  // A URL's path or query can itself contain emphasis and other Markdown delimiters.
  // Only mask URLs for detection. The renderer always receives the original message.
  let source = "";
  let cursor = 0;
  for (const { start, end } of findLinks(text)) {
    source += text.slice(cursor, start) + "https://example.com";
    cursor = end;
  }
  source += text.slice(cursor);
  // A code span or a link is already Markdown. No need to parse these ranges
  // or build a normalized rendering copy just to choose the message component.
  if (
    /\|\|[^|\n]+\|\|/.test(source) ||
    mathSpans(source, []).some((span) => span.kind !== "literal")
  )
    return true;
  return parser.parse(normalizeCjkEmphasis(source), {}).some((token) => {
    if (token.type === "paragraph_open" || token.type === "paragraph_close") return false;
    if (token.type !== "inline") return true;
    return token.children?.some((child) => child.type !== "text" && child.type !== "softbreak");
  });
}
