/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Pressable, Text, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  useHoverCardTriggerProps,
} from "./hover-card";

const env = vi.hoisted(() => ({
  web: true,
  safeZone: null as null | { onEnterSafeZone: () => void; onLeaveSafeZone: () => void },
}));

vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return env.web;
  },
  get isNative() {
    return !env.web;
  },
}));
// The safe zone's geometry has its own tests; here the card only needs to hear enter and leave.
vi.mock("@/hooks/use-hover-safe-zone", () => ({
  useHoverSafeZone: (options: {
    enabled: boolean;
    onEnterSafeZone: () => void;
    onLeaveSafeZone: () => void;
  }) => {
    env.safeZone = options.enabled ? options : null;
  },
}));

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

function place(node: Element, box: Box) {
  node.getBoundingClientRect = () =>
    ({ ...box, x: box.left, y: box.top, right: 0, bottom: 0, toJSON: () => box }) as DOMRect;
}

function Card({
  openDelayMs,
  openOnClick,
  canOpen,
  focusable,
  onRowPress,
}: {
  openDelayMs?: number;
  openOnClick?: boolean;
  canOpen?: () => boolean;
  focusable?: boolean;
  onRowPress?: () => void;
}) {
  return (
    <Pressable testID="row" onPress={onRowPress}>
      <HoverCard openDelayMs={openDelayMs} openOnClick={openOnClick} canOpen={canOpen}>
        <HoverCardTrigger focusable={focusable} accessibilityLabel="Details">
          <Text testID="trigger-text">Trigger</Text>
        </HoverCardTrigger>
        <HoverCardContent placement="bottom" align="start" testID="card">
          <View testID="card-body">
            <button type="button">Action</button>
          </View>
        </HoverCardContent>
      </HoverCard>
    </Pressable>
  );
}

function trigger(): HTMLElement {
  return screen.getByTestId("trigger-text").parentElement as HTMLElement;
}

function card(): HTMLElement | null {
  return screen.queryByTestId("card");
}

function pointerEnter(node: Element) {
  act(() => {
    fireEvent(node, new Event("pointerover", { bubbles: true }));
  });
}

function pointerLeave(node: Element) {
  act(() => {
    fireEvent(node, new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body }));
  });
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms); // virtual time
  });
}

async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms); // virtual time
  });
}

/** Reports the card's size, as react-native-web's resize observer would. */
function sizeCard(width: number, height: number) {
  const handler = (card() as unknown as Record<string, unknown>).__reactLayoutHandler;
  if (typeof handler !== "function") throw new Error("The card has no layout handler");
  act(() => handler({ nativeEvent: { layout: { x: 0, y: 0, width, height } } }));
}

function key(target: Element, keyName: string) {
  const event = new KeyboardEvent("keydown", { key: keyName, bubbles: true, cancelable: true });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.useFakeTimers();
  env.web = true;
  env.safeZone = null;
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: 1_024,
  });
  Object.defineProperty(document.documentElement, "clientHeight", {
    configurable: true,
    value: 768,
  });
  window.dispatchEvent(new Event("resize"));
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document.documentElement, "clientWidth");
  Reflect.deleteProperty(document.documentElement, "clientHeight");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("HoverCard off the web", () => {
  it("renders only the trigger and never mounts the content", () => {
    env.web = false;
    let triggerProps: unknown = "unset";
    function Probe() {
      triggerProps = useHoverCardTriggerProps();
      return null;
    }
    render(
      <HoverCard>
        <HoverCardTrigger>
          <Text testID="trigger-text">Trigger</Text>
        </HoverCardTrigger>
        <HoverCardContent placement="top" testID="card">
          <Text>Details</Text>
        </HoverCardContent>
        <Probe />
      </HoverCard>,
    );

    expect(screen.getByTestId("trigger-text").textContent).toBe("Trigger");
    expect(card()).toBeNull();
    expect(triggerProps).toBeNull();
  });
});

describe("HoverCard on the web", () => {
  it("reopens a focused trigger immediately on click after Escape", () => {
    render(<Card focusable openOnClick openDelayMs={400} />);
    act(() => trigger().focus());
    expect(card()).not.toBeNull();
    key(trigger(), "Escape");
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(trigger());
    fireEvent.click(screen.getByTestId("trigger-text"));
    expect(card()).not.toBeNull();
  });

  it("keeps the click action of other triggers independent of hover", () => {
    const onRowPress = vi.fn();
    render(<Card onRowPress={onRowPress} />);
    fireEvent.click(screen.getByTestId("trigger-text"));
    expect(onRowPress).toHaveBeenCalledOnce();
    expect(card()).toBeNull();
  });

  it("opens under the pointer, measures off-screen, then sits against its trigger", async () => {
    render(<Card />);
    place(trigger(), { left: 100, top: 200, width: 80, height: 20 });

    pointerEnter(trigger());
    expect(card()).not.toBeNull();
    expect(document.getElementById("overlay-root")?.contains(card())).toBe(true);
    expect(card()?.style.top).toBe("-9999px");

    await flush();
    sizeCard(150, 60);
    await flush();

    expect(card()?.style.top).toBe("224px");
    expect(card()?.style.left).toBe("100px");
  });

  it("waits out its open delay, and never opens for a pointer that left first", () => {
    render(<Card openDelayMs={300} />);

    pointerEnter(trigger());
    pointerEnter(trigger());
    advance(299);
    expect(card()).toBeNull();
    pointerLeave(trigger());
    advance(500);
    expect(card()).toBeNull();

    pointerEnter(trigger());
    advance(300);
    expect(card()).not.toBeNull();

    // Once open, crossing back onto the trigger does not wait again.
    pointerLeave(trigger());
    pointerEnter(trigger());
    advance(100);
    expect(card()).not.toBeNull();
  });

  it("stays closed when the caller says it cannot open", () => {
    render(<Card canOpen={() => false} />);

    pointerEnter(trigger());

    expect(card()).toBeNull();
  });

  it("closes a short grace after the pointer leaves, unless it comes back", () => {
    render(<Card />);
    pointerEnter(trigger());

    pointerLeave(trigger());
    advance(50);
    act(() => env.safeZone?.onEnterSafeZone());
    advance(200);
    expect(card()).not.toBeNull();

    act(() => env.safeZone?.onLeaveSafeZone());
    act(() => env.safeZone?.onLeaveSafeZone());
    advance(100);
    expect(card()).toBeNull();
  });

  it("closes when the page scrolls or the window resizes, but not when the card scrolls", () => {
    render(<Card />);
    pointerEnter(trigger());

    act(() => {
      screen.getByTestId("card-body").dispatchEvent(new Event("scroll"));
    });
    expect(card()).not.toBeNull();

    act(() => {
      document.body.dispatchEvent(new Event("scroll"));
    });
    expect(card()).toBeNull();

    pointerEnter(trigger());
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(card()).toBeNull();
  });

  it("keeps a press on the card from pressing the row the trigger sits in", () => {
    const onRowPress = vi.fn();
    render(<Card onRowPress={onRowPress} />);
    pointerEnter(trigger());

    fireEvent.click(screen.getByText("Action"));
    fireEvent.contextMenu(screen.getByText("Action"));

    expect(onRowPress).not.toHaveBeenCalled();
  });

  it("opens on focus and from the keyboard, moving focus into the card", () => {
    render(<Card focusable />);
    expect(trigger().getAttribute("tabindex")).toBe("0");
    expect(trigger().getAttribute("aria-label")).toBe("Details");

    act(() => trigger().focus());
    expect(card()).not.toBeNull();

    // Escape closes it and leaves focus on the trigger.
    expect(key(trigger(), "Escape").defaultPrevented).toBe(true);
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(trigger());

    // A closed trigger opens again from the keyboard and focuses the card's first control.
    expect(key(trigger(), "ArrowDown").defaultPrevented).toBe(true);
    expect(card()).not.toBeNull();
    advance(16);
    expect(document.activeElement).toBe(screen.getByText("Action"));

    // Escape from inside the card sends focus back to the trigger.
    key(screen.getByText("Action"), "Escape");
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it("stays open while keyboard focus is inside, and closes once it leaves", () => {
    render(
      <>
        <Card focusable />
        <button type="button">Elsewhere</button>
      </>,
    );
    act(() => trigger().focus());
    expect(trigger().matches(":focus-visible")).toBe(true);

    pointerLeave(trigger());
    advance(200);
    expect(card()).not.toBeNull();

    // Another key on the open trigger is not the card's to handle.
    expect(key(trigger(), "a").defaultPrevented).toBe(false);

    act(() => screen.getByText("Elsewhere").focus());
    advance(100);
    expect(card()).toBeNull();
  });

  it("leaves keys alone that are not its own", () => {
    render(<Card focusable />);

    // Escape on a closed card, and a key while focus is elsewhere, do nothing.
    expect(key(trigger(), "Escape").defaultPrevented).toBe(false);
    expect(key(trigger(), "a").defaultPrevented).toBe(false);
    expect(card()).toBeNull();
  });

  it("lets an inline element act as the trigger and measures its box", async () => {
    function InlineTrigger() {
      const props = useHoverCardTriggerProps();
      return (
        <span data-testid="inline" {...props}>
          link
        </span>
      );
    }
    render(
      <HoverCard>
        <InlineTrigger />
        <HoverCardContent placement="top" testID="card">
          <Text>Details</Text>
        </HoverCardContent>
      </HoverCard>,
    );
    const inline = screen.getByTestId("inline");
    place(inline, { left: 300, top: 400, width: 40, height: 16 });

    pointerEnter(inline);
    await flush();
    sizeCard(100, 50);
    await flush();

    expect(card()?.style.top).toBe("346px");
    expect(card()?.style.left).toBe("270px");

    pointerLeave(inline);
    advance(100);
    expect(card()).toBeNull();
  });

  it("drops its timers when it unmounts", () => {
    const { unmount } = render(<Card openDelayMs={300} />);
    pointerEnter(trigger());

    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("HoverCard pieces outside a card", () => {
  it("renders a bare trigger and no content", () => {
    let triggerProps: unknown = "unset";
    function Probe() {
      triggerProps = useHoverCardTriggerProps();
      return null;
    }
    render(
      <>
        <HoverCardTrigger>
          <Text testID="trigger-text">Alone</Text>
        </HoverCardTrigger>
        <HoverCardContent placement="top" testID="card">
          <Text>Details</Text>
        </HoverCardContent>
        <Probe />
      </>,
    );

    expect(screen.getByTestId("trigger-text").textContent).toBe("Alone");
    expect(card()).toBeNull();
    expect(triggerProps).toBeNull();
  });
});
