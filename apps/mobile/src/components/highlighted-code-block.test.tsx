// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { HighlightedCodeBlock } from "./highlighted-code-block";

const env = vi.hoisted(() => ({
  isCompact: false,
  setClipboard: vi.fn(async (_text: string) => true),
}));

vi.mock("expo-clipboard", () => ({ setStringAsync: env.setClipboard }));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => env.isCompact,
}));
// Colours come from the theme at render time; a marker style is enough to tell a highlighted
// token from plain text.
vi.mock("@/styles/syntax-token-styles", () => ({
  syntaxTokenStyleFor: () => ({ fontStyle: "italic" }),
}));
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  Check: ({ color }: { color?: string }) => <span data-icon="Check" data-color={color} />,
  Copy: ({ color }: { color?: string }) => <span data-icon="Copy" data-color={color} />,
}));

const textStyle = {
  fontFamily: "monospace",
  fontSize: 13,
  color: "#123456",
  backgroundColor: "#f4f4f5",
  padding: 12,
};

function block(props: Partial<React.ComponentProps<typeof HighlightedCodeBlock>> = {}) {
  return (
    <HighlightedCodeBlock
      code={"const answer = 42;\n"}
      language="ts"
      inheritedStyles={{ letterSpacing: 1 }}
      textStyle={textStyle}
      {...props}
    />
  );
}

const codeNode = (container: HTMLElement) =>
  container.querySelector('[data-paseo-markdown-tag="code"]') as HTMLElement;
const preNode = (container: HTMLElement) =>
  container.querySelector('[data-paseo-markdown-tag="pre"]') as HTMLElement;
const highlightedSpans = (container: HTMLElement) =>
  [...codeNode(container).querySelectorAll<HTMLElement>("*")].filter(
    (node) => node.style.fontStyle === "italic",
  );

async function flushClipboard() {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  env.isCompact = false;
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("HighlightedCodeBlock", () => {
  it("renders the fence body as highlighted tokens without its closing newline", () => {
    const { container } = render(block());
    expect(codeNode(container).textContent).toBe("const answer = 42;");
    const spans = highlightedSpans(container).map((node) => node.textContent);
    expect(spans).toContain("const");
    expect(spans).toContain("42");
  });

  it("keeps line breaks between highlighted lines", () => {
    const { container } = render(block({ code: "const a = 1;\nconst b = 2;\n" }));
    expect(codeNode(container).textContent).toBe("const a = 1;\nconst b = 2;");
  });

  it.each(["typescript", "TypeScript {1,3}", ".ts"])(
    "resolves the fence info %j to the same highlighter as ts",
    (language) => {
      const reference = render(block());
      const expected = highlightedSpans(reference.container).map((node) => node.textContent);
      reference.unmount();
      expect(expected.length).toBeGreaterThan(0);

      const { container } = render(block({ language }));
      expect(highlightedSpans(container).map((node) => node.textContent)).toEqual(expected);
    },
  );

  it.each([null, undefined, "   ", "not-a-real-language"])(
    "falls back to plain text for the fence info %j",
    (language) => {
      const { container } = render(block({ language }));
      expect(codeNode(container).textContent).toBe("const answer = 42;");
      expect(highlightedSpans(container)).toHaveLength(0);
    },
  );

  it("tags the block with its fence language for selection copy", () => {
    const { container, rerender } = render(block({ language: "ts {1,3}" }));
    expect(preNode(container).getAttribute("data-paseo-markdown-language")).toBe("ts");
    rerender(block({ language: null }));
    expect(preNode(container).hasAttribute("data-paseo-markdown-language")).toBe(false);
  });

  it("puts the box styles on the wrapper and the font styles on the text", () => {
    const { container } = render(block());
    const pre = preNode(container);
    const code = codeNode(container);
    expect(pre.style.backgroundColor).toBe("rgb(244, 244, 245)");
    expect(pre.style.paddingTop).toBe("12px");
    expect(pre.style.position).toBe("relative");
    expect(pre.style.fontSize).toBe("");

    expect(code.style.fontSize).toBe("13px");
    expect(code.style.lineHeight).toBe("19px");
    expect(code.style.color).toBe("rgb(18, 52, 86)");
    expect(code.style.letterSpacing).toBe("1px");
    expect(code.style.backgroundColor).toBe("");
  });

  it("leaves font styles to the inherited text style when the fence style sets none", () => {
    const { container } = render(block({ textStyle: { padding: 4 } }));
    const code = codeNode(container);
    expect(code.style.fontSize).toBe("");
    expect(code.style.lineHeight).toBe("");
    expect(code.style.letterSpacing).toBe("1px");
  });

  it("reveals the copy button on hover, and always on a compact layout", () => {
    const { container, rerender } = render(block());
    const button = screen.getByRole("button", { name: "Copy code" });
    expect(button.style.opacity).toBe("0");

    fireEvent.pointerEnter(preNode(container));
    expect(button.style.opacity).toBe("1");
    fireEvent.pointerLeave(preNode(container));
    expect(button.style.opacity).toBe("0");

    env.isCompact = true;
    rerender(block({ language: "js" }));
    expect(screen.getByRole("button", { name: "Copy code" }).style.opacity).toBe("1");
  });

  it("copies the code without trailing blank lines, which would run the last line in a terminal", async () => {
    render(block({ code: "npm test\n\n  \n", language: "sh" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await flushClipboard();
    expect(env.setClipboard).toHaveBeenCalledWith("npm test");
  });

  it("confirms the copy for a moment, restarting the moment on a second copy", async () => {
    vi.useFakeTimers();
    const { container } = render(block());
    const icon = () => container.querySelector("[data-icon]")?.getAttribute("data-icon");
    expect(icon()).toBe("Copy");

    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await flushClipboard();
    expect(icon()).toBe("Check");

    act(() => {
      vi.advanceTimersByTime(1000); // virtual time
    });
    fireEvent.click(screen.getByRole("button", { name: "Copied" }));
    await flushClipboard();
    act(() => {
      vi.advanceTimersByTime(1000); // virtual time
    });
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(500); // virtual time
    });
    expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
    expect(icon()).toBe("Copy");
  });

  it("does not touch the clipboard for a block with nothing but whitespace lines", async () => {
    render(block({ code: "\n\n", language: null }));
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await flushClipboard();
    expect(env.setClipboard).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
  });

  it("drops a pending confirmation reset when the block unmounts", async () => {
    vi.useFakeTimers();
    const view = render(block());
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await flushClipboard();
    expect(vi.getTimerCount()).toBe(1);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("brightens the copy icon under the pointer", () => {
    const { container } = render(block());
    const button = screen.getByRole("button", { name: "Copy code" });
    const color = () => container.querySelector("[data-icon]")?.getAttribute("data-color");
    const resting = color();
    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    expect(color()).not.toBe(resting);
    fireEvent.pointerLeave(button, { pointerType: "mouse" });
    expect(color()).toBe(resting);
  });
});
