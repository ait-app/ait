/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createActivePromptPublisher, type ChatOutlinePrompt } from "./model";
import type { ChatOutlineRailProps } from "./rail";
import { ChatOutlineRail } from "./rail.web";

const h = vi.hoisted(() => ({
  panelWidth: 1200,
  setPanelWidth: null as ((width: number) => void) | null,
  reducedMotion: false,
}));

// jsdom lays nothing out, so the panel's measured width is supplied by the test. The
// threshold the rail asks about is still the rail's own.
vi.mock("@/hooks/use-container-width", async () => {
  const { useEffect, useState } = await import("react");
  return {
    useContainerWidthBelow: (threshold: number) => {
      const [isBelow, setIsBelow] = useState(h.panelWidth < threshold);
      useEffect(() => {
        h.setPanelWidth = (width) => setIsBelow(width < threshold);
        return () => {
          h.setPanelWidth = null;
        };
      }, [threshold]);
      return { onLayout: () => {}, isBelow };
    },
  };
});
vi.mock("react-native-reanimated", () => ({ useReducedMotion: () => h.reducedMotion }));

const HOVER_DELAY_MS = 150;

const prompts = [
  { seq: 3, preview: "Set up the project" },
  { seq: 9, preview: "Add the login form" },
  { seq: 14, preview: "Fix the failing test" },
  { seq: 21, preview: "Write the changelog" },
  { seq: 30, preview: "Ship it" },
] as ChatOutlinePrompt[];

function mount(overrides: Partial<ChatOutlineRailProps> = {}) {
  const activePrompt = createActivePromptPublisher();
  const onJumpToPrompt = vi.fn();
  const view = render(
    <ChatOutlineRail
      prompts={prompts}
      activePrompt={activePrompt}
      onJumpToPrompt={onJumpToPrompt}
      {...overrides}
    />,
  );
  return { ...view, activePrompt, onJumpToPrompt };
}

function tick(container: HTMLElement, seq: number): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-testid="chat-outline-tick-${seq}"]`);
  if (!element) throw new Error(`Missing tick ${seq}`);
  return element;
}

function rail(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-testid="chat-outline-rail"]');
}

function pillSize(container: HTMLElement, seq: number): { width: string; height: string } {
  const pill = tick(container, seq).firstElementChild as HTMLElement;
  return { width: pill.style.width, height: pill.style.height };
}

function previews(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('[data-testid="chat-outline-preview"]')).map(
    (node) => node.textContent ?? "",
  );
}

/** Rests the pointer on a tick long enough for the hover intent to fire. */
function hover(container: HTMLElement, seq: number) {
  fireEvent.pointerEnter(rail(container)!, { clientX: 10, clientY: 100 });
  fireEvent.pointerEnter(tick(container, seq).parentElement!);
  act(() => {
    vi.advanceTimersByTime(HOVER_DELAY_MS); // virtual time
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  h.panelWidth = 1200;
  h.reducedMotion = false;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ChatOutlineRail", () => {
  it("renders nothing for a conversation with fewer than two prompts", () => {
    const { container } = mount({ prompts: prompts.slice(0, 1) });
    expect(container.childElementCount).toBe(0);
  });

  it("lists one tab per prompt, labelled with its position and preview", () => {
    const { container } = mount();

    const tabs = Array.from(rail(container)!.querySelectorAll('[role="tab"]'));
    expect(rail(container)?.getAttribute("role")).toBe("tablist");
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "1 of 5: Set up the project",
      "2 of 5: Add the login form",
      "3 of 5: Fix the failing test",
      "4 of 5: Write the changelog",
      "5 of 5: Ship it",
    ]);
    expect(previews(container)).toEqual([]);
  });

  it("hides the rail while the panel is too narrow to spare the column", () => {
    h.panelWidth = 917;
    const { container } = mount();
    expect(rail(container)).toBeNull();

    act(() => h.setPanelWidth?.(918));
    expect(rail(container)).not.toBeNull();
  });

  it("marks the prompt the reader is in as it changes, with a wider pill", () => {
    const { container, activePrompt } = mount();
    expect(container.querySelectorAll('[aria-selected="true"]')).toHaveLength(0);
    expect(pillSize(container, 9)).toEqual({ width: "10px", height: "2px" });

    act(() => activePrompt.publish(9));

    expect(tick(container, 9).getAttribute("aria-selected")).toBe("true");
    expect(tick(container, 3).getAttribute("aria-selected")).toBe("false");
    expect(pillSize(container, 9)).toEqual({ width: "18px", height: "2px" });
  });

  it("jumps to a prompt when its tick is pressed", () => {
    const { container, onJumpToPrompt } = mount();

    fireEvent.click(tick(container, 14));

    expect(onJumpToPrompt).toHaveBeenCalledTimes(1);
    expect(onJumpToPrompt).toHaveBeenCalledWith(14);
  });

  it("previews and magnifies a tick only after the pointer rests on it", () => {
    const { container } = mount();

    fireEvent.pointerEnter(rail(container)!, { clientX: 10, clientY: 100 });
    fireEvent.pointerEnter(tick(container, 14).parentElement!, { clientX: 10, clientY: 100 });
    act(() => {
      vi.advanceTimersByTime(HOVER_DELAY_MS - 1); // virtual time
    });
    expect(previews(container)).toEqual([]);

    act(() => {
      vi.advanceTimersByTime(1); // virtual time
    });

    expect(previews(container)).toEqual(["Fix the failing test"]);
    expect(pillSize(container, 14)).toEqual({ width: "26px", height: "4px" });
    // Neighbours swell less the further they sit from the pointer; the far ends rest.
    expect(pillSize(container, 9)).toEqual({ width: "22px", height: "3.5px" });
    expect(pillSize(container, 21)).toEqual({ width: "22px", height: "3.5px" });
    expect(Number.parseFloat(pillSize(container, 3).width)).toBeCloseTo(14);
    expect(Number.parseFloat(pillSize(container, 30).width)).toBeCloseTo(14);
  });

  it("follows the pointer between ticks at once after the first activation", () => {
    const { container } = mount();
    hover(container, 14);

    fireEvent.pointerEnter(tick(container, 21).parentElement!);

    expect(previews(container)).toEqual(["Write the changelog"]);
    expect(pillSize(container, 21).width).toBe("26px");
  });

  it("restarts the wait when the pointer is still crossing the rail sideways", () => {
    const { container } = mount();
    fireEvent.pointerEnter(rail(container)!, { clientX: 10, clientY: 100 });
    fireEvent.pointerEnter(tick(container, 14).parentElement!, { clientX: 10, clientY: 100 });
    act(() => {
      vi.advanceTimersByTime(HOVER_DELAY_MS - 10); // virtual time
    });

    fireEvent.pointerMove(rail(container)!, { clientX: 30, clientY: 101 });
    act(() => {
      vi.advanceTimersByTime(HOVER_DELAY_MS - 10); // virtual time
    });
    expect(previews(container)).toEqual([]);

    act(() => {
      vi.advanceTimersByTime(10); // virtual time
    });
    expect(previews(container)).toEqual(["Fix the failing test"]);
  });

  it("drops the preview and the magnification when the pointer leaves the rail", () => {
    const { container } = mount();
    hover(container, 14);

    fireEvent.pointerLeave(rail(container)!);

    expect(previews(container)).toEqual([]);
    expect(pillSize(container, 14)).toEqual({ width: "10px", height: "2px" });
  });

  it("shows the preview without magnifying when the reader prefers reduced motion", () => {
    h.reducedMotion = true;
    const { container } = mount();

    hover(container, 14);

    expect(previews(container)).toEqual(["Fix the failing test"]);
    expect(pillSize(container, 14)).toEqual({ width: "10px", height: "2px" });
    expect(pillSize(container, 9)).toEqual({ width: "10px", height: "2px" });
  });

  it("previews the tick that has keyboard focus, until it blurs", () => {
    const { container } = mount();

    fireEvent.focus(tick(container, 9));
    expect(previews(container)).toEqual(["Add the login form"]);
    expect(pillSize(container, 9).width).toBe("26px");

    fireEvent.blur(tick(container, 9));
    expect(previews(container)).toEqual([]);
  });

  it("lets the pointer take the preview over from keyboard focus, and gives it back", () => {
    const { container } = mount();
    fireEvent.focus(tick(container, 9));

    hover(container, 21);
    expect(previews(container)).toEqual(["Write the changelog"]);

    fireEvent.pointerLeave(rail(container)!);
    expect(previews(container)).toEqual(["Add the login form"]);
  });

  it("releases keyboard attention from a tick once it has been pressed", () => {
    const { container } = mount();
    fireEvent.focus(tick(container, 9));

    fireEvent.click(tick(container, 9));

    expect(previews(container)).toEqual([]);
  });

  it("forgets the hovered tick when the panel narrows under the pointer", () => {
    const { container } = mount();
    hover(container, 14);

    act(() => h.setPanelWidth?.(600));
    expect(rail(container)).toBeNull();

    act(() => h.setPanelWidth?.(1200));
    expect(previews(container)).toEqual([]);
  });

  it("cancels a pending hover when the rail unmounts", () => {
    const { container, unmount } = mount();
    fireEvent.pointerEnter(rail(container)!, { clientX: 10, clientY: 100 });
    fireEvent.pointerEnter(tick(container, 14).parentElement!, { clientX: 10, clientY: 100 });

    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("ChatOutlineRail on native", () => {
  it("renders no rail, since native navigates the transcript by scrolling", async () => {
    // Vite resolves "./rail" to the web file; the native one is named by extension.
    const nativeRailPath: string = "./rail.tsx";
    const native = (await import(/* @vite-ignore */ nativeRailPath)) as typeof import("./rail");

    expect(
      native.ChatOutlineRail({
        prompts,
        activePrompt: createActivePromptPublisher(),
        onJumpToPrompt: () => {},
      }),
    ).toBeNull();
  });
});
