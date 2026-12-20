const OPENING_TAG = "<quoted-text>";
const CLOSING_TAG = "</quoted-text>";

/**
 * The host refuses an attachment whose JSON is larger than 128 KiB, and the message with it.
 * The limit here leaves room for the rest of the attachment around the passage. It is a limit
 * on one quote: the host also bounds a message as a whole, which several long quotes can
 * still exceed together.
 */
const MAX_QUOTE_JSON_BYTES = 120 * 1024;
const MAX_TITLE_CHARACTERS = 80;

/**
 * A passage as the agent receives it: marked off from what the user writes about it, the way
 * the history of a forked conversation is.
 *
 * The tag name has a separator so that a session read back from the provider's own
 * transcript, where the block is part of the message text, shows it folded away.
 */
export function quoteText(passage: string): string {
  const body = wellFormed(passage)
    .replace(/\r\n?/g, "\n")
    // Indentation on the first line belongs to the passage; blank lines around it do not.
    .replace(/^(?:[ \t]*\n)+|\s+$/g, "");
  return body ? `${OPENING_TAG}\n${body}\n${CLOSING_TAG}` : "";
}

/** Whether an attachment's text is a passage quoted from a conversation. */
export function isQuoteText(text: string): boolean {
  return text.startsWith(`${OPENING_TAG}\n`) && text.endsWith(`\n${CLOSING_TAG}`);
}

/** Whether the host will take the passage as one attachment. */
export function fitsInQuote(passage: string): boolean {
  return new TextEncoder().encode(JSON.stringify(passage)).length <= MAX_QUOTE_JSON_BYTES;
}

/** The first line of the passage as it read on screen, to tell one quote from another. */
export function quoteTitle(preview: string): string {
  const line =
    wellFormed(preview)
      .split(/\r\n?|\n/)
      .map((candidate) => candidate.replace(/\s+/g, " ").trim())
      .find(Boolean) ?? "";
  // Counted in characters, not UTF-16 units, so the cut never falls inside an emoji.
  const characters = Array.from(line);
  return characters.length > MAX_TITLE_CHARACTERS
    ? `${characters
        .slice(0, MAX_TITLE_CHARACTERS - 1)
        .join("")
        .trimEnd()}…`
    : line;
}

/**
 * Half of a surrogate pair is not text: the host cannot read a message that carries one, and
 * drops the connection instead of the message. With the `u` flag the class matches only the
 * halves that stand alone.
 */
function wellFormed(text: string): string {
  return text.replace(/[\uD800-\uDFFF]/gu, "\uFFFD");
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
