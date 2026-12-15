import { touchesWord } from "./cjk-emphasis";
import { markdownLiteralRanges } from "./html";

/** Adapt complete TeX pairs for MD4C without changing the stored or copied message. */
export function normalizeLatexDelimiters(source: string): string {
  if (!source.includes("\\(") && !source.includes("\\[")) return source;
  const ranges = /`|~~~|\][(:]|^(?: {4}|\t)/m.test(source)
    ? markdownLiteralRanges(source, { skipLinks: true })
    : [];
  let rangeIndex = 0;
  let open = -1;
  let dollars = "";
  let result = "";
  let cursor = 0;

  // Consume escaped backslashes in pairs. In particular, a TeX row break
  // followed by [spacing] is not a display-math opener.
  for (const match of source.matchAll(/\\[\\$()[\]]|\$+|\r?\n[ \t]*\r?\n/g)) {
    const { index } = match;
    const token = match[0];
    while (rangeIndex < ranges.length && ranges[rangeIndex].end <= index) {
      rangeIndex++;
      open = -1;
      dollars = "";
    }
    if (ranges[rangeIndex]?.start <= index) continue;
    if (token === "\\\\" || token === "\\$") continue;
    if (token[0] === "$") {
      open = -1;
      if (token === dollars) dollars = "";
      else if (!dollars && !touchesWord(source, index, "before")) {
        // A price or a lone closing dollar must not consume later TeX pairs.
        if (token === "$$" || (token === "$" && !/[\s\d]/.test(source[index + 1] ?? " ")))
          dollars = token;
      }
      continue;
    }
    if (token[0] !== "\\") {
      // No pair can cross a paragraph break.
      open = -1;
      dollars = "";
      continue;
    }
    if (dollars) continue;
    if (token === "\\(" || token === "\\[") {
      open = index;
      continue;
    }
    if (open < 0) continue;
    const display = source[open + 1] === "[";
    const start = open;
    open = -1;
    if (token !== (display ? "\\]" : "\\)")) continue;
    const body = source.slice(start + 2, index);
    if (!body.trim()) continue;
    const marker = display ? "$$" : "$";
    const end = index + 2;
    result += source.slice(cursor, start);
    if (touchesWord(source, start, "before") || result.endsWith("$")) result += " ";
    result += marker + body + marker;
    if (touchesWord(source, end, "after") || source[end] === "$") result += " ";
    cursor = end;
  }
  return result + source.slice(cursor);
}
