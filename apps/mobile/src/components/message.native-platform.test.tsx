// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetainedPanelActiveContext } from "@/hooks/use-retained-panel-active";
import { i18n } from "@/i18n/i18next";
import { formatMessageTimestamp } from "@/utils/time";
import { AssistantTurnFooter, ExpandableBadge, UserMessage } from "./message";

// message.tsx picks its native behaviour (tap-to-reveal footer, masked shimmer) from the platform
// constants; this file runs the same components with the platform reported as iOS/Android.
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  isWeb: false,
  isNative: true,
}));

const animation = vi.hoisted(() => ({
  cancelAnimation: vi.fn(),
  withRepeat: vi.fn((value: number, _count: number, _reverse: boolean) => value),
  withTiming: vi.fn((to: number, _config: { duration: number; easing: unknown }) => to),
}));

vi.mock("react-native-reanimated", async () => {
  const { View } = await import("react-native");
  const { useRef } = await import("react");
  return {
    default: { View },
    Easing: { linear: "linear" },
    cancelAnimation: animation.cancelAnimation,
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useSharedValue: (initial: number) => useRef({ value: initial }).current,
    withRepeat: animation.withRepeat,
    withTiming: animation.withTiming,
  };
});
vi.mock("@react-native-masked-view/masked-view", () => ({
  default: ({
    maskElement,
    children,
  }: {
    maskElement: React.ReactNode;
    children: React.ReactNode;
  }) => (
    <div data-testid="shimmer">
      <div data-testid="shimmer-mask">{maskElement}</div>
      {children}
    </div>
  ),
}));
vi.mock("lucide-react-native", async (importOriginal) => {
  const icon = (name: string) => {
    const Icon = () => <span data-icon={name} />;
    Icon.displayName = name;
    return Icon;
  };
  return {
    ...(await importOriginal<typeof import("lucide-react-native")>()),
    CheckSquare: icon("CheckSquare"),
    FileSymlink: icon("FileSymlink"),
    MessageSquareCode: icon("MessageSquareCode"),
    MicVocal: icon("MicVocal"),
    Scissors: icon("Scissors"),
    Sparkles: icon("Sparkles"),
    TriangleAlertIcon: icon("TriangleAlertIcon"),
  };
});
vi.mock("@/components/markdown/renderer", () => ({ MarkdownRenderer: () => null }));
vi.mock("@/components/rewind/use-rewind-agent-mutation", () => ({
  useRewindAgentMutation: () => ({ rewindAgent: vi.fn(), isPending: false }),
}));
vi.mock("@/components/rewind/rewind-menu", () => ({ RewindMenu: () => null }));
vi.mock("@/components/assistant-fork-menu", () => ({ AssistantForkMenu: () => null }));
vi.mock("@/components/attachment-lightbox", () => ({ AttachmentLightbox: () => null }));
vi.mock("./tool-call-details", () => ({ ToolCallDetailsContent: () => null }));
vi.mock("./tool-call-sheet", () => ({ useToolCallSheet: () => ({ openToolCall: vi.fn() }) }));
vi.mock("@/utils/rich-clipboard", () => ({ writeMarkdownToRichClipboard: vi.fn() }));

const resizeObservers = vi.hoisted(() => [] as Array<{ notify: (element: Element) => void }>);

vi.hoisted(() => {
  class ResizeObserverDouble {
    private readonly targets = new Set<Element>();
    constructor(private readonly callback: (entries: Array<{ target: Element }>) => void) {
      resizeObservers.push(this);
    }
    observe(target: Element) {
      this.targets.add(target);
    }
    unobserve(target: Element) {
      this.targets.delete(target);
    }
    disconnect() {
      this.targets.clear();
    }
    notify(element: Element) {
      if (this.targets.has(element)) this.callback([{ target: element }]);
    }
  }
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: ResizeObserverDouble,
  });
});

/** Reports a layout box to the element the way the platform's layout pass would. */
function reportLayout(element: Element, box: { width: number; height: number }) {
  Object.defineProperty(element, "offsetWidth", { configurable: true, value: box.width });
  Object.defineProperty(element, "offsetHeight", { configurable: true, value: box.height });
  act(() => {
    resizeObservers.forEach((observer) => observer.notify(element));
  });
}

const TIMESTAMP = new Date(2026, 3, 30, 10, 5, 0).getTime();

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("message components on a native platform", () => {
  it("keeps a sent message's actions visible without any hover", () => {
    render(<UserMessage message="Ship it" timestamp={TIMESTAMP} />);
    expect(screen.getByTestId("user-message-trailing-row").style.opacity).toBe("1");
  });

  it("reveals the turn's end time on tap and hides it again after three seconds", () => {
    vi.useFakeTimers();
    const completedAt = new Date(TIMESTAMP);
    const timestamp = formatMessageTimestamp(completedAt);
    render(
      <AssistantTurnFooter
        getContent={() => "body"}
        completedAt={completedAt}
        durationMs={65_000}
      />,
    );
    const label = screen.getByRole("button", { name: `Worked for 1m 5s, ended ${timestamp}` });
    const visible = () => label.firstElementChild?.lastElementChild?.textContent;
    expect(visible()).toBe("Worked for 1m 5s");

    fireEvent.click(label);
    expect(visible()).toBe(timestamp);
    act(() => {
      vi.advanceTimersByTime(2_999); // virtual time
    });
    expect(visible()).toBe(timestamp);
    act(() => {
      vi.advanceTimersByTime(1); // virtual time
    });
    expect(visible()).toBe("Worked for 1m 5s");
  });

  it("hides the end time at once on a second tap and restarts the reveal window", () => {
    vi.useFakeTimers();
    const completedAt = new Date(TIMESTAMP);
    const timestamp = formatMessageTimestamp(completedAt);
    const view = render(
      <AssistantTurnFooter
        getContent={() => "body"}
        completedAt={completedAt}
        durationMs={65_000}
      />,
    );
    const label = screen.getByRole("button", { name: /ended/ });
    const visible = () => label.firstElementChild?.lastElementChild?.textContent;

    fireEvent.click(label);
    fireEvent.click(label);
    expect(visible()).toBe("Worked for 1m 5s");

    fireEvent.click(label);
    expect(visible()).toBe(timestamp);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores taps on a footer that has only one label to show", () => {
    vi.useFakeTimers();
    render(<AssistantTurnFooter getContent={() => "body"} durationMs={65_000} />);
    fireEvent.click(screen.getByLabelText("Worked for 1m 5s"));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sweeps a masked shimmer across a loading badge once its row has been measured", async () => {
    const view = render(
      <ExpandableBadge label="Running" secondaryLabel="npm test" isExpanded={false} isLoading />,
    );
    // Nothing to sweep across until the row reports a size.
    expect(screen.queryByTestId("shimmer")).toBeNull();

    const row = screen.getByText("Running").parentElement as HTMLElement;
    reportLayout(row, { width: 200, height: 22 });

    const mask = await screen.findByTestId("shimmer-mask");
    expect(mask.textContent).toBe("Runningnpm test");
    // The highlight is 28% of the row wide and travels from just before the row to just past it.
    const peakWidth = 56;
    await waitFor(() =>
      expect(animation.withTiming).toHaveBeenCalledWith(200 + peakWidth, {
        duration: 1370,
        easing: "linear",
      }),
    );
    expect(animation.withRepeat).toHaveBeenCalledWith(200 + peakWidth, -1, false);

    view.rerender(<ExpandableBadge label="Running" secondaryLabel="npm test" isExpanded={false} />);
    expect(screen.queryByTestId("shimmer")).toBeNull();
    expect(animation.cancelAnimation).toHaveBeenCalled();
  });

  it("keeps the highlight at least 32px wide on a narrow row and masks a label with no summary", async () => {
    render(<ExpandableBadge label="Go" isExpanded={false} isLoading />);
    reportLayout(screen.getByText("Go").parentElement as HTMLElement, { width: 60, height: 22 });

    const mask = await screen.findByTestId("shimmer-mask");
    expect(mask.textContent).toBe("Go");
    // Short labels sweep faster: 1.25s + 2 chars * 8ms - 0.25s, floored at one second.
    await waitFor(() =>
      expect(animation.withTiming).toHaveBeenCalledWith(60 + 32, {
        duration: 1016,
        easing: "linear",
      }),
    );
  });

  it("stops the shimmer animation while its panel is retained in the background", async () => {
    const badge = (active: boolean) => (
      <RetainedPanelActiveContext.Provider value={active}>
        <ExpandableBadge label="Running" isExpanded={false} isLoading />
      </RetainedPanelActiveContext.Provider>
    );
    const view = render(badge(true));
    reportLayout(screen.getByText("Running").parentElement as HTMLElement, {
      width: 200,
      height: 22,
    });
    await waitFor(() => expect(animation.withRepeat).toHaveBeenCalledTimes(1));

    animation.cancelAnimation.mockClear();
    view.rerender(badge(false));
    expect(animation.cancelAnimation).toHaveBeenCalled();
    expect(animation.withRepeat).toHaveBeenCalledTimes(1);
    expect(document.getElementById("paseo-toolcall-shimmer-keyframes")).toBeNull();
  });
});
