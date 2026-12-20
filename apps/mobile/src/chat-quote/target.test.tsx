/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChatQuoteProvider,
  useChatQuoteHandler,
  useChatQuoteTarget,
  type ChatQuoteTarget,
  type QuotedPassage,
} from "./target";

const PASSAGE: QuotedPassage = { text: "the **passage**", preview: "the passage" };

let target: ChatQuoteTarget | null = null;

function Transcript() {
  target = useChatQuoteTarget();
  return null;
}

function Composer({ onQuote }: { onQuote: ((passage: QuotedPassage) => void) | null }) {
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
    target?.quote(PASSAGE);

    expect(onQuote).toHaveBeenCalledExactlyOnceWith(PASSAGE);
  });

  it("has nowhere to quote into while the composer has nowhere to keep a quote", () => {
    render(
      <ChatQuoteProvider>
        <Transcript />
        <Composer onQuote={null} />
      </ChatQuoteProvider>,
    );

    expect(target?.canQuote()).toBe(false);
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
    target?.quote(PASSAGE);
    expect(onQuote).not.toHaveBeenCalled();
  });

  it("follows the composer's current handler", () => {
    const first = vi.fn();
    const second = vi.fn();
    const chat = (onQuote: (passage: QuotedPassage) => void) => (
      <ChatQuoteProvider>
        <Transcript />
        <Composer onQuote={onQuote} />
      </ChatQuoteProvider>
    );
    const { rerender } = render(chat(first));

    rerender(chat(second));
    target?.quote(PASSAGE);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledExactlyOnceWith(PASSAGE);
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
