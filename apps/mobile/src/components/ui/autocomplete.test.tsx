// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { Autocomplete, type AutocompleteOption } from "./autocomplete";

/** Animation frames the component asked for, run only when a test flushes them. */
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;

function flushFrames() {
  act(() => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(0));
  });
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  frames = new Map();
  nextFrame = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    nextFrame += 1;
    frames.set(nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
    frames.delete(handle);
  });
});

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await i18n.changeLanguage("en");
});

function renderError() {
  render(<Autocomplete options={[]} selectedIndex={-1} onSelect={() => {}} errorMessage="boom" />);
}

describe("Autocomplete error row", () => {
  it("keeps the English prefix", () => {
    renderError();
    expect(screen.getByText("Error: boom")).toBeTruthy();
  });

  it("translates the prefix around the message", async () => {
    await i18n.changeLanguage("zh-CN");
    renderError();
    const expected = i18n.t("common.errors.withMessage", { message: "boom", lng: "zh-CN" });
    expect(expected).not.toBe("Error: boom");
    expect(screen.getByText(expected)).toBeTruthy();
  });
});

const COMMANDS: AutocompleteOption[] = [
  { id: "plan", label: "/plan", description: "Plan before acting", kind: "command" },
  {
    id: "review",
    label: "\u26A1\uFE0F /review",
    description: "\u26A1 Review the diff",
    detail: "\u26A1 [path]",
    kind: "command",
  },
  { id: "bare", label: "/bare", kind: "command" },
];

const FILES: AutocompleteOption[] = [
  { id: "src", label: "src", detail: "\u26A1", description: "apps/mobile", kind: "directory" },
  { id: "readme", label: "README.md", detail: "2 KB", kind: "file" },
];

/** A row is the pressable around an option's label. */
function row(label: string): HTMLElement {
  const node = screen.getAllByText(label).at(-1)?.closest<HTMLElement>('[tabindex="0"]');
  if (!node) throw new Error(`No row for ${label}`);
  return node;
}

/** Reports a layout to a react-native-web view, as its resize observer would. */
function fireLayout(node: Element, layout: { y: number; height: number }) {
  const handler = (node as unknown as Record<string, unknown>).__reactLayoutHandler;
  if (typeof handler !== "function") throw new Error("The node has no layout handler");
  act(() => handler({ nativeEvent: { layout: { x: 0, width: 300, ...layout } } }));
}

describe("Autocomplete states", () => {
  it("shows the translated loading text, or the caller's", async () => {
    await i18n.changeLanguage("zh-CN");
    const { container } = render(
      <Autocomplete options={COMMANDS} selectedIndex={0} onSelect={() => {}} isLoading />,
    );
    expect(container.textContent).toBe(i18n.t("common.states.loading", { lng: "zh-CN" }));
    cleanup();

    const custom = render(
      <Autocomplete
        options={[]}
        selectedIndex={-1}
        onSelect={() => {}}
        isLoading
        loadingText="Searching files"
      />,
    );
    expect(custom.container.textContent).toBe("Searching files");
  });

  it("shows that nothing matched, with the caller's wording when given", () => {
    const { container } = render(
      <Autocomplete options={[]} selectedIndex={-1} onSelect={() => {}} />,
    );
    expect(container.textContent).toBe("No results found");
    cleanup();

    const custom = render(
      <Autocomplete options={[]} selectedIndex={-1} onSelect={() => {}} emptyText="No commands" />,
    );
    expect(custom.container.textContent).toBe("No commands");
  });
});

describe("Autocomplete options", () => {
  it("lists commands with their descriptions inline, without the bolt glyph", () => {
    const { container } = render(
      <Autocomplete options={COMMANDS} selectedIndex={-1} onSelect={() => {}} />,
    );

    expect(row("/plan").textContent).toBe("/planPlan before acting");
    expect(row("/review").textContent).toBe("/reviewReview the diff");
    expect(row("/bare").textContent).toBe("/bare");
    expect(container.textContent).not.toContain("\u26A1");
  });

  it("lists files and folders with their detail and description", () => {
    render(<Autocomplete options={FILES} selectedIndex={-1} onSelect={() => {}} />);

    // A detail that is only a bolt glyph is dropped rather than shown empty.
    expect(row("src").textContent).toBe("srcapps/mobile");
    expect(row("README.md").textContent).toBe("README.md2 KB");
  });

  it("explains the selected command in a card above the list", () => {
    const { container, rerender } = render(
      <Autocomplete options={COMMANDS} selectedIndex={1} onSelect={() => {}} />,
    );

    const card = container.firstElementChild?.firstElementChild;
    expect(card?.textContent).toBe("/reviewReview the diff[path]");

    // A command without a description, a file, and no selection get no card.
    rerender(<Autocomplete options={COMMANDS} selectedIndex={2} onSelect={() => {}} />);
    expect(container.firstElementChild?.childElementCount).toBe(1);
    rerender(<Autocomplete options={FILES} selectedIndex={0} onSelect={() => {}} />);
    expect(container.firstElementChild?.childElementCount).toBe(1);
  });

  it("omits the hint from the card of a command that has no detail", () => {
    const { container } = render(
      <Autocomplete options={COMMANDS} selectedIndex={0} onSelect={() => {}} />,
    );

    expect(container.firstElementChild?.firstElementChild?.textContent).toBe(
      "/planPlan before acting",
    );
  });

  it("highlights only the selected row", () => {
    render(<Autocomplete options={COMMANDS} selectedIndex={2} onSelect={() => {}} />);

    expect(row("/bare").style.backgroundColor).not.toBe("");
    expect(row("/plan").style.backgroundColor).toBe("");
  });

  it("selects the option whose row is pressed", () => {
    const onSelect = vi.fn();
    render(<Autocomplete options={FILES} selectedIndex={0} onSelect={onSelect} />);

    fireEvent.click(row("README.md"));

    expect(onSelect).toHaveBeenCalledExactlyOnceWith(FILES[1]);
  });
});

describe("Autocomplete scrolling", () => {
  const MANY: AutocompleteOption[] = Array.from({ length: 6 }, (_, index) => ({
    id: `option-${index}`,
    label: `option ${index}`,
    kind: "command",
  }));
  let scroll: ReturnType<typeof vi.fn<(options: ScrollToOptions) => void>>;

  /** The list's scroll node, with its rows laid out 40 tall in a 100-tall viewport. */
  function layOut(): HTMLElement {
    const scroller = row("option 0").parentElement?.parentElement;
    if (!scroller) throw new Error("No scroll view");
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 240 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 100 });
    fireLayout(scroller, { y: 0, height: 100 });
    MANY.forEach((option, index) => {
      fireLayout(row(option.label), { y: index * 40, height: 40 });
    });
    return scroller;
  }

  beforeEach(() => {
    scroll = vi.fn<(options: ScrollToOptions) => void>();
    Object.defineProperty(window.HTMLElement.prototype, "scroll", {
      configurable: true,
      writable: true,
      value: scroll,
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(window.HTMLElement.prototype, "scroll");
  });

  it("opens pinned to the bottom, where the best match sits next to the input", () => {
    render(<Autocomplete options={MANY} selectedIndex={5} onSelect={() => {}} />);
    const scroller = row("option 0").parentElement?.parentElement as HTMLElement;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 240 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 100 });
    scroll.mockClear();

    flushFrames();

    expect(scroll).toHaveBeenCalledWith({ top: 240, left: 0, behavior: "auto" });
  });

  it("scrolls a selection below the viewport up until its row is fully visible", () => {
    const { rerender } = render(
      <Autocomplete options={MANY} selectedIndex={0} onSelect={() => {}} />,
    );
    layOut();
    flushFrames();
    scroll.mockClear();

    rerender(<Autocomplete options={MANY} selectedIndex={3} onSelect={() => {}} />);
    flushFrames();

    // Row 3 spans 120–160; a 100-tall viewport must start at 60 to show all of it.
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 60, left: 0, behavior: "auto" });
  });

  it("scrolls back to a selection above the viewport", () => {
    const { rerender } = render(
      <Autocomplete options={MANY} selectedIndex={0} onSelect={() => {}} />,
    );
    const scroller = layOut();
    flushFrames();
    // The user has scrolled to the bottom since.
    Object.defineProperty(scroller, "scrollTop", { configurable: true, value: 140 });
    fireEvent.scroll(scroller);
    scroll.mockClear();

    rerender(<Autocomplete options={MANY} selectedIndex={1} onSelect={() => {}} />);
    flushFrames();

    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 40, left: 0, behavior: "auto" });
  });

  it("leaves the list alone while the selection is already in view or there is none", () => {
    const { rerender } = render(
      <Autocomplete options={MANY} selectedIndex={0} onSelect={() => {}} />,
    );
    layOut();
    flushFrames();
    scroll.mockClear();

    rerender(<Autocomplete options={MANY} selectedIndex={1} onSelect={() => {}} />);
    flushFrames();
    rerender(<Autocomplete options={MANY} selectedIndex={-1} onSelect={() => {}} />);
    flushFrames();

    expect(scroll).not.toHaveBeenCalled();
  });
});
