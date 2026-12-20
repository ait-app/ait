import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  useContextMenu,
} from "@/components/ui/context-menu";
import { hasFinePointer } from "@/hooks/use-fine-pointer";
import { writeClipboardContent } from "@/utils/rich-clipboard";
import { getDefaultMarkdownClipboardEnvironment } from "@/utils/rich-clipboard-default-environment";
import { keepsPlatformMenu, readChatSelection, type ChatSelection } from "./selection.web";
import { useChatQuoteTarget, type ChatQuoteTarget, type QuotedPassage } from "./target";

const DISPLAY_CONTENTS: CSSProperties = { display: "contents" };

/**
 * Right-clicking a selection in the transcript offers to quote it into the composer.
 *
 * The menu replaces the platform's only while there is a passage to quote and a composer to
 * take it, and then carries Copy, which is what the platform's offers for a selection. Every
 * other right click keeps the platform menu.
 */
export function ChatQuoteSurface({ children }: { children: ReactNode }) {
  const target = useChatQuoteTarget();
  if (!target) {
    return children;
  }
  // A right click comes from a mouse, so the menu opens at the pointer in a narrow window too.
  return (
    <ContextMenu compactMode="popover">
      <QuoteMenu target={target}>{children}</QuoteMenu>
    </ContextMenu>
  );
}

function QuoteMenu({ target, children }: { target: ChatQuoteTarget; children: ReactNode }) {
  const { t } = useTranslation();
  const menu = useContextMenu();
  // Read when the menu opens: by the time an item is chosen the selection may be gone.
  const selectionRef = useRef<ChatSelection | null>(null);
  const chosenPassageRef = useRef<QuotedPassage | null>(null);
  const [quotable, setQuotable] = useState(true);

  const openForSelection = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (
        event.defaultPrevented ||
        isOutsideTranscript(event) ||
        isLongPress(event) ||
        !target.canQuote() ||
        keepsPlatformMenu(event.target)
      ) {
        return;
      }
      const selection = readChatSelection(event.currentTarget, window.getSelection());
      if (!selection) {
        return;
      }
      event.preventDefault();
      selectionRef.current = selection;
      setQuotable(selection.quotable);
      menu.setAnchorRect({ x: event.pageX, y: event.pageY, width: 0, height: 0 });
      menu.setOpen(true);
    },
    [menu, target],
  );

  const quote = useCallback(() => {
    const selection = selectionRef.current;
    chosenPassageRef.current = selection
      ? { text: selection.quote, preview: selection.preview }
      : null;
  }, []);

  // The closing menu hands focus back to whatever held it when it opened. The passage goes to
  // the composer after that, so the composer keeps the focus it takes.
  useEffect(() => {
    if (menu.open) {
      return;
    }
    const passage = chosenPassageRef.current;
    chosenPassageRef.current = null;
    if (passage !== null) {
      target.quote(passage);
    }
  }, [menu.open, target]);

  const copy = useCallback(() => {
    const selection = selectionRef.current;
    if (!selection) {
      return;
    }
    void writeClipboardContent(selection, getDefaultMarkdownClipboardEnvironment()).catch(
      (error: unknown) => {
        console.warn("[chat-quote] Failed to copy the selection", error);
      },
    );
  }, []);

  return (
    <>
      <div onContextMenu={openForSelection} style={DISPLAY_CONTENTS}>
        {children}
      </div>
      <ContextMenuContent align="start" minWidth={180} testID="chat-selection-context-menu">
        <ContextMenuItem
          onSelect={quote}
          disabled={!quotable}
          description={quotable ? undefined : t("agentStream.selection.quoteTooLong")}
          testID="chat-selection-quote"
        >
          {t("agentStream.selection.quote")}
        </ContextMenuItem>
        <ContextMenuItem onSelect={copy} testID="chat-selection-copy">
          {t("common.actions.copy")}
        </ContextMenuItem>
      </ContextMenuContent>
    </>
  );
}

/**
 * A long press on a touch screen is how text gets selected there, and the platform's menu is
 * what extends the selection. The pointer type tells a finger on a laptop's touch screen from
 * its mouse; where the event carries none, the device's primary pointer decides.
 */
function isLongPress(event: MouseEvent): boolean {
  const { pointerType } = event.nativeEvent as { pointerType?: string };
  return pointerType === "touch" || !hasFinePointer();
}

/**
 * React hands a surface the events of everything rendered from inside it, including a dialog
 * or another menu that sits elsewhere on the page.
 */
function isOutsideTranscript(event: MouseEvent<HTMLDivElement>): boolean {
  return !(event.target instanceof Node && event.currentTarget.contains(event.target));
}
