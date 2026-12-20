import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";

export interface QuotedPassage {
  /** What the agent is given: Markdown for assistant prose, a fenced block for lines of code. */
  text: string;
  /** The same passage as it read on screen. */
  preview: string;
}

type QuoteHandler = (passage: QuotedPassage) => void;

export interface ChatQuoteTarget {
  /** Whether a composer is mounted to take the passage. */
  canQuote: () => boolean;
  quote: QuoteHandler;
}

interface ChatQuoteRegistry extends ChatQuoteTarget {
  register: (handler: QuoteHandler) => () => void;
}

const ChatQuoteContext = createContext<ChatQuoteRegistry | null>(null);

/**
 * Joins a chat's transcript to the composer under it.
 *
 * The composer owns what goes out with the next message, so it registers how a passage is
 * attached and the transcript only hands the passage over. A chat shown without a composer
 * registers nothing, which is how the transcript knows not to offer the action.
 */
export function ChatQuoteProvider({ children }: { children: ReactNode }) {
  const handlerRef = useRef<QuoteHandler | null>(null);
  const registry = useMemo<ChatQuoteRegistry>(
    () => ({
      canQuote: () => handlerRef.current !== null,
      quote: (passage) => handlerRef.current?.(passage),
      register: (handler) => {
        handlerRef.current = handler;
        return () => {
          if (handlerRef.current === handler) {
            handlerRef.current = null;
          }
        };
      },
    }),
    [],
  );
  return <ChatQuoteContext.Provider value={registry}>{children}</ChatQuoteContext.Provider>;
}

/** For the transcript. Null outside a chat that can be quoted into. */
export function useChatQuoteTarget(): ChatQuoteTarget | null {
  return useContext(ChatQuoteContext);
}

/**
 * For the composer: takes the passages quoted from the transcript it sits under. A composer
 * with nowhere to keep a quote passes null and stays out of it.
 */
export function useChatQuoteHandler(handler: QuoteHandler | null): void {
  const registry = useContext(ChatQuoteContext);
  useEffect(() => (handler ? registry?.register(handler) : undefined), [handler, registry]);
}
