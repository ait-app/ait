/** @vitest-environment jsdom */
import React, { useCallback, useRef, type ReactNode } from "react";
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { ChatQuoteSurface } from "./surface.web";
import { ChatQuoteProvider, useChatQuoteHandler, type QuotedPassage } from "./target";

// Vite resolves "./surface" to the web file; the native one has to be named by extension,
// which TypeScript only accepts through a non-literal specifier.
const nativeSurfacePath: string = "./surface.tsx";
const { ChatQuoteSurface: NativeSurface } = (await import(
  /* @vite-ignore */ nativeSurfacePath
)) as typeof import("./surface");

const env = vi.hoisted(() => ({
  finePointer: true,
  compact: false,
  copied: [] as Array<{ plainText: string; html: string | null }>,
}));

vi.mock("@/constants/platform", () => ({ isWeb: true, isNative: false }));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => env.compact,
  getIsElectronRuntimeMac: () => false,
  WORKSPACE_SECONDARY_HEADER_HEIGHT: 36,
}));
// The sheet is a native presentation; show what it holds so a menu inside it can be found.
vi.mock("@gorhom/bottom-sheet", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@gorhom/bottom-sheet");
  const { forwardRef } = await import("react");
  return {
    ...actual,
    BottomSheetModal: forwardRef(function Sheet(props: { children?: ReactNode }, _ref) {
      return <div data-testid="sheet">{props.children}</div>;
    }),
  };
});
// The writer has its own tests; this one records what the menu hands it.
vi.mock("@/utils/rich-clipboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/rich-clipboard")>()),
  writeClipboardContent: async (content: { plainText: string; html: string | null }) => {
    env.copied.push({ plainText: content.plainText, html: content.html });
  },
}));

const onQuote = vi.fn<(passage: QuotedPassage) => void>();

/** Stands in for the composer: takes the passage and the focus, as the real one does. */
function Composer() {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const quote = useCallback((passage: QuotedPassage) => {
    onQuote(passage);
    inputRef.current?.focus();
  }, []);
  useChatQuoteHandler(quote);
  return <textarea ref={inputRef} data-testid="composer" />;
}

function Chat({ children, composer = true }: { children: ReactNode; composer?: boolean }) {
  return (
    <ChatQuoteProvider>
      <ChatQuoteSurface>{children}</ChatQuoteSurface>
      {composer ? <Composer /> : null}
    </ChatQuoteProvider>
  );
}

const TRANSCRIPT = (
  <>
    <div data-testid="user-message">Why is it slow?</div>
    <div data-testid="assistant-message">
      <p>
        Use <strong>the cache</strong> here, see <a href="https://example.com/docs">the docs</a>.
      </p>
    </div>
    <button data-testid="row-action">Fork</button>
  </>
);

/** A fenced block as the transcript renders it: one span per token, line breaks between. */
const CODE = (
  <div data-testid="assistant-message">
    <div data-paseo-markdown-tag="pre" data-paseo-markdown-language="sh">
      <span data-paseo-markdown-tag="code" data-testid="code">
        <span># install</span>
        <span>{"\n"}</span>
        <span>npm ci</span>
      </span>
    </div>
  </div>
);

function select(node: Node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * Asks for the context menu on the element, as a right click unless told otherwise, and
 * reports whether the platform menu was replaced.
 */
function rightClick(target: Element, pointerType = "mouse"): boolean {
  const event = createEvent.contextMenu(target, { clientX: 120, clientY: 80 });
  // jsdom builds a MouseEvent; Chromium's is a PointerEvent that says what pressed.
  Object.defineProperty(event, "pointerType", { value: pointerType });
  return !fireEvent(target, event);
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  vi.stubGlobal("matchMedia", () => ({ matches: env.finePointer }));
  env.finePointer = true;
  env.compact = false;
  env.copied = [];
});

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("ChatQuoteSurface on web", () => {
  it("quotes a selection in an assistant message as its Markdown", () => {
    render(<Chat>{TRANSCRIPT}</Chat>);
    const strong = screen.getByText("the cache");
    select(strong.parentElement!);

    expect(rightClick(strong)).toBe(true);
    expect(screen.getByTestId("chat-selection-quote").textContent).toBe("Quote");
    fireEvent.click(screen.getByTestId("chat-selection-quote"));

    expect(onQuote).toHaveBeenCalledExactlyOnceWith({
      text: "Use **the cache** here, see [the docs](https://example.com/docs).",
      preview: "Use the cache here, see the docs.",
    });
    expect(screen.queryByTestId("chat-selection-quote")).toBeNull();
  });

  it("quotes a selection outside assistant prose as the text itself", () => {
    render(<Chat>{TRANSCRIPT}</Chat>);
    const prompt = screen.getByTestId("user-message");
    select(prompt);

    expect(rightClick(prompt)).toBe(true);
    fireEvent.click(screen.getByTestId("chat-selection-quote"));

    expect(onQuote).toHaveBeenCalledExactlyOnceWith({
      text: "Why is it slow?",
      preview: "Why is it slow?",
    });
  });

  it("quotes lines of code inside a fence, and copies them bare", () => {
    render(<Chat>{CODE}</Chat>);
    select(screen.getByTestId("code"));

    rightClick(screen.getByTestId("code"));
    fireEvent.click(screen.getByTestId("chat-selection-quote"));
    select(screen.getByTestId("code"));
    rightClick(screen.getByTestId("code"));
    fireEvent.click(screen.getByTestId("chat-selection-copy"));

    expect(onQuote).toHaveBeenCalledExactlyOnceWith({
      text: "```sh\n# install\nnpm ci\n```",
      preview: "# install\nnpm ci",
    });
    expect(env.copied.map((content) => content.plainText)).toEqual(["# install\nnpm ci"]);
  });

  it("quotes part of a line of code as the text itself", () => {
    render(<Chat>{CODE}</Chat>);
    select(screen.getByText("npm ci"));

    rightClick(screen.getByText("npm ci"));
    fireEvent.click(screen.getByTestId("chat-selection-quote"));

    expect(onQuote).toHaveBeenCalledExactlyOnceWith({ text: "npm ci", preview: "npm ci" });
  });

  it("says so, and quotes nothing, when the passage is too long to send", () => {
    render(
      <Chat>
        <div data-testid="user-message">{"x".repeat(130 * 1024)}</div>
      </Chat>,
    );
    select(screen.getByTestId("user-message"));

    expect(rightClick(screen.getByTestId("user-message"))).toBe(true);
    const quote = screen.getByTestId("chat-selection-quote");
    expect(quote.textContent).toBe("QuoteToo long to quote");
    fireEvent.click(quote);

    expect(onQuote).not.toHaveBeenCalled();
    expect(screen.getByTestId("chat-selection-copy")).toBeTruthy();
  });

  it("opens at the pointer in a narrow window too, and the composer still takes the focus", () => {
    env.compact = true;
    render(<Chat>{TRANSCRIPT}</Chat>);
    select(screen.getByTestId("user-message"));

    rightClick(screen.getByTestId("user-message"));
    expect(screen.queryByTestId("sheet")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-selection-quote"));

    expect(onQuote).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(screen.getByTestId("composer"));
  });

  it("leaves a right click to a part of the transcript that has its own menu", () => {
    render(
      <Chat>
        {TRANSCRIPT}
        <div data-testid="file-chip" onContextMenu={(event) => event.preventDefault()}>
          notes.md
        </div>
      </Chat>,
    );
    select(screen.getByTestId("user-message"));

    rightClick(screen.getByTestId("file-chip"));

    expect(screen.queryByTestId("chat-selection-quote")).toBeNull();
  });

  it("quotes only after the closing menu has handed focus back to its opener", () => {
    const order: string[] = [];
    onQuote.mockImplementationOnce(() => {
      order.push("quote");
    });
    render(<Chat>{TRANSCRIPT}</Chat>);
    const opener = screen.getByTestId("row-action");
    opener.focus();
    select(screen.getByTestId("user-message"));
    rightClick(screen.getByTestId("user-message"));
    // The pointer takes focus into the menu on its way to the item.
    screen.getByTestId("chat-selection-quote").focus();
    opener.addEventListener("focus", () => order.push("focus returned"));

    fireEvent.click(screen.getByTestId("chat-selection-quote"));

    expect(order).toEqual(["focus returned", "quote"]);
    expect(document.activeElement).toBe(screen.getByTestId("composer"));
  });

  it("copies an assistant selection as Markdown with its rich half", () => {
    render(<Chat>{TRANSCRIPT}</Chat>);
    const strong = screen.getByText("the cache");
    select(strong.parentElement!);
    rightClick(strong);

    fireEvent.click(screen.getByTestId("chat-selection-copy"));

    expect(onQuote).not.toHaveBeenCalled();
    expect(env.copied).toHaveLength(1);
    expect(env.copied[0]?.plainText).toBe(
      "Use **the cache** here, see [the docs](https://example.com/docs).",
    );
    expect(env.copied[0]?.html).toContain("<strong>the cache</strong>");
  });

  it("copies any other selection as plain text", () => {
    render(<Chat>{TRANSCRIPT}</Chat>);
    select(screen.getByTestId("user-message"));
    rightClick(screen.getByTestId("user-message"));

    fireEvent.click(screen.getByTestId("chat-selection-copy"));

    expect(env.copied).toEqual([{ plainText: "Why is it slow?", html: null }]);
  });

  it("quotes nothing when the menu is dismissed", () => {
    render(<Chat>{TRANSCRIPT}</Chat>);
    select(screen.getByTestId("user-message"));
    rightClick(screen.getByTestId("user-message"));

    fireEvent.keyDown(screen.getByTestId("chat-selection-quote"), { key: "Escape" });

    expect(screen.queryByTestId("chat-selection-quote")).toBeNull();
    expect(onQuote).not.toHaveBeenCalled();
  });
});

describe("ChatQuoteSurface keeps the platform menu", () => {
  function expectPlatformMenu(target: Element) {
    expect(rightClick(target)).toBe(false);
    expect(screen.queryByTestId("chat-selection-quote")).toBeNull();
  }

  it("when nothing is selected", () => {
    render(<Chat>{TRANSCRIPT}</Chat>);

    expectPlatformMenu(screen.getByTestId("user-message"));
  });

  it("when the selection reaches outside the transcript", () => {
    render(
      <div data-testid="page">
        <p>Sidebar</p>
        <Chat>{TRANSCRIPT}</Chat>
      </div>,
    );
    select(screen.getByTestId("page"));

    expectPlatformMenu(screen.getByTestId("user-message"));
  });

  it("on a link, which only the platform can open elsewhere", () => {
    render(<Chat>{TRANSCRIPT}</Chat>);
    select(screen.getByTestId("assistant-message"));

    expectPlatformMenu(screen.getByText("the docs"));
  });

  it("when the chat has no composer to quote into", () => {
    render(<Chat composer={false}>{TRANSCRIPT}</Chat>);
    select(screen.getByTestId("user-message"));

    expectPlatformMenu(screen.getByTestId("user-message"));
  });

  it("outside a chat that can be quoted into", () => {
    render(<ChatQuoteSurface>{TRANSCRIPT}</ChatQuoteSurface>);
    select(screen.getByTestId("user-message"));

    expectPlatformMenu(screen.getByTestId("user-message"));
  });

  it("on a touch screen, where a long press is how text gets selected", () => {
    env.finePointer = false;
    render(<Chat>{TRANSCRIPT}</Chat>);
    select(screen.getByTestId("user-message"));

    expectPlatformMenu(screen.getByTestId("user-message"));
  });

  it("on a long press of a touch screen that comes with a mouse", () => {
    render(<Chat>{TRANSCRIPT}</Chat>);
    select(screen.getByTestId("user-message"));

    expect(rightClick(screen.getByTestId("user-message"), "touch")).toBe(false);
    expect(screen.queryByTestId("chat-selection-quote")).toBeNull();
  });

  it("in a dialog opened from a message, which sits outside the transcript", () => {
    render(
      <Chat>
        {TRANSCRIPT}
        {createPortal(<div data-testid="dialog">Image preview</div>, document.body)}
      </Chat>,
    );
    select(screen.getByTestId("user-message"));

    expectPlatformMenu(screen.getByTestId("dialog"));
  });
});

describe("ChatQuoteSurface on native", () => {
  it("renders the transcript as it is", () => {
    render(
      <ChatQuoteProvider>
        <NativeSurface>{TRANSCRIPT}</NativeSurface>
      </ChatQuoteProvider>,
    );

    expect(screen.getByTestId("user-message").textContent).toBe("Why is it slow?");
  });
});
