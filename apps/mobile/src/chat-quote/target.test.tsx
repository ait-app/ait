/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChatQuoteProvider,
  useChatQuoteHandler,
  useChatQuoteTarget,
  type ChatQuoteTarget,
} from "./target";

let target: ChatQuoteTarget | null = null;

function Transcript() {
  target = useChatQuoteTarget();
  return null;
}

function Composer({ onQuote }: { onQuote: (passage: string) => void }) {
  useChatQuoteHandler(onQuote);
  return null;
}

afterEach(() => {
  cleanup();
  target = null;
});

describe("ChatQuoteProvider", () => {
  it("hands a quoted passage to the composer mounted under it", () => {
    const onQuote = vi.fn();
    render(
      <ChatQuoteProvider>
        <Transcript />
        <Composer onQuote={onQuote} />
      </ChatQuoteProvider>,
    );

    expect(target?.canQuote()).toBe(true);
    target?.quote("the passage");

    expect(onQuote).toHaveBeenCalledExactlyOnceWith("the passage");
  });

  it("has nowhere to quote into once the composer is gone", () => {
    const onQuote = vi.fn();
    const chat = (composer: boolean) => (
      <ChatQuoteProvider>
        <Transcript />
        {composer ? <Composer onQuote={onQuote} /> : null}
      </ChatQuoteProvider>
    );
    const { rerender } = render(chat(true));

    rerender(chat(false));

    expect(target?.canQuote()).toBe(false);
    target?.quote("the passage");
    expect(onQuote).not.toHaveBeenCalled();
  });

  it("follows the composer's current handler", () => {
    const first = vi.fn();
    const second = vi.fn();
    const chat = (onQuote: (passage: string) => void) => (
      <ChatQuoteProvider>
        <Transcript />
        <Composer onQuote={onQuote} />
      </ChatQuoteProvider>
    );
    const { rerender } = render(chat(first));

    rerender(chat(second));
    target?.quote("the passage");

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledExactlyOnceWith("the passage");
  });

  it("offers no target outside a chat, and a composer there registers nothing", () => {
    const onQuote = vi.fn();
    render(
      <>
        <Transcript />
        <Composer onQuote={onQuote} />
      </>,
    );

    expect(target).toBeNull();
  });
});
