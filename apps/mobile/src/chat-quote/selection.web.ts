import {
  createAssistantSelectionClipboardContent,
  selectedAssistantCodeLines,
} from "@/assistant-selection-copy/content.web";
import { fenceCode } from "./text";

export interface ChatSelection {
  /** Markdown for assistant prose, the selected text itself for everything else. */
  plainText: string;
  /** Present only where copying the selection would also write rich text. */
  html: string | null;
  /**
   * The passage as it is quoted. Lines of code copy bare, to paste into an editor, but go into
   * a quote inside a fence: a quoted `# install` would otherwise read as a heading.
   */
  quote: string;
}

/**
 * The selection as copying it would give it, when it lies inside this transcript.
 *
 * A selection that reaches outside — the whole page after Select All, or text in another
 * pane — is not a passage of this chat, and answers null.
 */
export function readChatSelection(
  transcript: Element,
  selection: Selection | null,
): ChatSelection | null {
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) {
    return null;
  }
  const range = selection.getRangeAt(0);
  if (!transcript.contains(range.startContainer) || !transcript.contains(range.endContainer)) {
    return null;
  }
  const markdown = createAssistantSelectionClipboardContent(selection);
  if (markdown) {
    const code = selectedAssistantCodeLines(selection);
    return { ...markdown, quote: code ? fenceCode(code.code, code.language) : markdown.plainText };
  }
  const plainText = selection.toString();
  return plainText.trim() ? { plainText, html: null, quote: plainText } : null;
}

const PLATFORM_MENU_SELECTOR =
  'a[href], img, input, textarea, [contenteditable]:not([contenteditable="false"])';

/**
 * Links, images and text fields keep the platform's own menu: opening a link elsewhere,
 * saving an image and pasting are things only it can offer.
 */
export function keepsPlatformMenu(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(PLATFORM_MENU_SELECTOR) !== null;
}
