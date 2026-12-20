import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";

type QuoteHandler = (passage: string) => void;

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
 * The composer owns its live text, so it registers how a passage is added to it and the
 * transcript only hands the passage over. A chat shown without a composer registers nothing,
 * which is how the transcript knows not to offer the action.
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

/** For the composer: takes the passages quoted from the transcript it sits under. */
export function useChatQuoteHandler(handler: QuoteHandler): void {
  const registry = useContext(ChatQuoteContext);
  useEffect(() => registry?.register(handler), [handler, registry]);
}
