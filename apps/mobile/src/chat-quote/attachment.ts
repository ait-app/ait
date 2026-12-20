import type { QuoteContextAttachment } from "@/attachments/types";
import type { QuotedPassage } from "./target";
import { quoteText, quoteTitle } from "./text";

/**
 * The passage as an attachment of the next message in the conversation that keeps its
 * attachments under `scopeKey`. Null when there is nothing in the passage.
 */
export function buildQuoteAttachment(
  passage: QuotedPassage,
  scopeKey: string,
): QuoteContextAttachment | null {
  const text = quoteText(passage.text);
  if (!text) {
    return null;
  }
  return {
    kind: "quote",
    scopeKey,
    attachment: {
      type: "text",
      mimeType: "text/plain",
      title: quoteTitle(passage.preview) || quoteTitle(passage.text),
      text,
    },
  };
}
