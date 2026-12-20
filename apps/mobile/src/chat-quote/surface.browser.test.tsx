import { useCallback, useRef, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { ChatQuoteSurface } from "./surface.web";
import { ChatQuoteProvider, useChatQuoteHandler } from "./target";
import { appendQuote } from "./text";

vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => false,
}));

/** Stands in for the composer: adds the passage to its text and takes the focus. */
function Composer() {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const quote = useCallback((passage: string) => {
    const input = inputRef.current;
    if (!input) return;
    input.value = appendQuote(input.value, passage);
    input.focus();
  }, []);
  useChatQuoteHandler(quote);
  return <textarea ref={inputRef} data-testid="composer" defaultValue="About this:" />;
}

function Chat({ children }: { children: ReactNode }) {
  return (
    <ChatQuoteProvider>
      <ChatQuoteSurface>{children}</ChatQuoteSurface>
      <Composer />
    </ChatQuoteProvider>
  );
}

let root: Root | null = null;

afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
});

async function mount(transcript: ReactNode) {
  await i18n.changeLanguage("en");
  await page.viewport(900, 600);
  const container = document.body.appendChild(document.createElement("div"));
  container.style.cssText = "position:fixed;top:40px;left:40px;user-select:text";
  root = createRoot(container);
  flushSync(() => root!.render(<Chat>{transcript}</Chat>));
}

it("quotes a right-clicked selection into the composer and leaves the caret there", async () => {
  await mount(
    <div data-testid="assistant-message">
      <p data-testid="answer">
        Use <strong>the cache</strong> here.
      </p>
    </div>,
  );
  window.getSelection()!.selectAllChildren(page.getByTestId("answer").element());

  await userEvent.click(page.getByText("the cache"), { button: "right" });
  const quote = page.getByTestId("chat-selection-quote");
  await expect.element(quote).toBeInTheDocument();
  // Menus never finish their entering animation in this harness and stay hidden to a
  // positional click, so the item is clicked through the DOM.
  flushSync(() => (quote.element() as HTMLElement).click());

  const composer = page.getByTestId("composer").element() as HTMLTextAreaElement;
  expect(composer.value).toBe("About this:\n\n> Use **the cache** here.\n\n");
  await expect.poll(() => document.activeElement).toBe(composer);
  await expect.element(page.getByTestId("chat-selection-quote")).not.toBeInTheDocument();
});

it("leaves a right click with nothing selected to the browser", async () => {
  await mount(
    <div data-testid="assistant-message">
      <p data-testid="answer">Nothing is selected here.</p>
    </div>,
  );
  let replaced = false;
  document.addEventListener(
    "contextmenu",
    (event) => {
      replaced = event.defaultPrevented;
      // Keep Chromium's own menu from opening over the page under test.
      event.preventDefault();
    },
    { once: true },
  );

  await userEvent.click(page.getByTestId("answer"), { button: "right" });

  expect(replaced).toBe(false);
  await expect.element(page.getByTestId("chat-selection-quote")).not.toBeInTheDocument();
});
