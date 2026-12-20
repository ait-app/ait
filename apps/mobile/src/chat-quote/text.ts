/**
 * A passage as a Markdown blockquote.
 *
 * Every line carries the marker, blank ones included: a blank line without one would end the
 * quote there.
 */
export function formatQuote(passage: string): string {
  const lines = passage
    .replace(/\r\n?/g, "\n")
    // Indentation on the first line belongs to the passage; blank lines around it do not.
    .replace(/^(?:[ \t]*\n)+|\s+$/g, "")
    .split("\n");
  if (lines.length === 1 && lines[0] === "") {
    return "";
  }
  return lines.map((line) => (line.trim() ? `> ${line}` : ">")).join("\n");
}

/**
 * The draft with the passage quoted as its last block.
 *
 * The blank line after the quote is what lets the reply start outside it: Markdown reads a
 * line directly under a blockquote as more of the quote.
 */
export function appendQuote(draft: string, passage: string): string {
  const quote = formatQuote(passage);
  if (!quote) {
    return draft;
  }
  const written = draft.replace(/\s+$/, "");
  return `${written ? `${written}\n\n` : ""}${quote}\n\n`;
}

/**
 * Lines of code as a fenced block, so that quoting them keeps each on its own line and nothing
 * in them reads as Markdown.
 *
 * The fence is one backtick longer than the longest run of them in the code, which is what
 * stops the code from closing it. A language with a backtick in it is left out: Markdown
 * does not take one after a backtick fence, and the line would stop being a fence.
 */
export function fenceCode(code: string, language: string | null): string {
  const longestRun = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  const info = language?.includes("`") ? "" : (language?.trim() ?? "");
  return `${fence}${info}\n${code}\n${fence}`;
}
