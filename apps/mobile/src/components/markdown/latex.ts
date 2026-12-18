import { touchesWord } from "./cjk-emphasis";
import { markdownLiteralRanges } from "./literal-ranges";

type Range = { start: number; end: number };
type Span = Range & { kind: "tex" | "dollar" | "literal" };

/** Only a matched dollar pair owns its contents. A shell variable or a price can
 * otherwise hide every following TeX pair until the next paragraph. */
export function mathSpans(source: string, literals: Range[], urls: Range[] = []): Span[] {
  const spans: Span[] = [];
  let rangeIndex = 0;
  let urlIndex = 0;
  let tex = -1;
  let dollar = -1;
  // Consume escaped backslashes in pairs, including TeX row breaks before [spacing].
  for (const match of source.matchAll(/\\[\\$()[\]]|\$+|\r?\n[ \t]*\r?\n/g)) {
    const start = match.index;
    const token = match[0];
    const end = start + token.length;
    while (rangeIndex < literals.length && literals[rangeIndex].end <= start) {
      rangeIndex++;
      tex = dollar = -1;
    }
    if (literals[rangeIndex]?.start <= start) continue;
    if (token === "\\\\" || token === "\\$") continue;
    if (token[0] === "$") {
      // A URL can itself occur inside a formula. Ignore its dollars without
      // breaking the enclosing pair as we would for a code block.
      while (urlIndex < urls.length && urls[urlIndex].end <= start) urlIndex++;
      if (urls[urlIndex]?.start <= start) continue;
      tex = -1;
      const opener = spans[dollar];
      if (
        opener &&
        opener.end - opener.start === token.length &&
        !touchesWord(source, end, "after") &&
        source.slice(opener.end, start).trim()
      ) {
        // Discard tentative TeX pairs nested in an existing dollar formula.
        spans.length = dollar;
        spans.push({ start: opener.start, end, kind: "dollar" });
        dollar = -1;
      } else if (token.length <= 2 && !touchesWord(source, start, "before")) {
        dollar = spans.length;
        spans.push({ start, end, kind: "literal" });
      }
      continue;
    }
    if (token[0] !== "\\") {
      tex = dollar = -1;
      continue;
    }
    if (token === "\\(" || token === "\\[") {
      tex = start;
      continue;
    }
    if (tex < 0) continue;
    const closing = source[tex + 1] === "[" ? "\\]" : "\\)";
    if (token === closing && source.slice(tex + 2, start).trim()) {
      spans.push({ start: tex, end, kind: "tex" });
    }
    tex = -1;
  }
  return spans;
}

/** Adapt complete TeX pairs for MD4C without changing the stored or copied message. */
export function normalizeLatexDelimiters(source: string): string {
  if (!source.includes("\\(") && !source.includes("\\[")) return source;
  const literals = markdownLiteralRanges(source, { skipLinks: true });
  const spans = mathSpans(source, literals);
  let result = "";
  let cursor = 0;
  let pending = 0;
  for (const [index, { start, end, kind }] of spans.entries()) {
    if (kind === "literal") continue;
    // Before a command such as \lambda, MD4C can pair the new opening $
    // with an earlier $PATH or price. A word such as n_i already prevents it.
    if (kind === "tex" && !touchesWord(source, start + 2, "after")) {
      for (let i = pending; i < index; i++) {
        const literal = spans[i];
        result += source.slice(cursor, literal.start) + "\\$".repeat(literal.end - literal.start);
        cursor = literal.end;
      }
    }
    pending = index + 1;
    if (kind === "dollar") continue;
    const marker = source[start + 1] === "[" ? "$$" : "$";
    result += source.slice(cursor, start);
    if (touchesWord(source, start, "before") || result.endsWith("$")) result += " ";
    result += marker + source.slice(start + 2, end - 2) + marker;
    if (touchesWord(source, end, "after") || source[end] === "$") result += " ";
    cursor = end;
  }
  return result + source.slice(cursor);
}
