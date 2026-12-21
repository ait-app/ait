/** @vitest-environment jsdom */
import React, { createRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

const env = vi.hoisted(() => ({ compact: false }));

vi.mock("@/constants/platform", () => ({ isWeb: true, isNative: false }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => env.compact }));

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

type ContentProps = Omit<React.ComponentProps<typeof TooltipContent>, "children">;

function Tip({
  content,
  onPress,
  disabled,
  ...tooltip
}: Omit<React.ComponentProps<typeof Tooltip>, "children"> & {
  content?: ContentProps;
  onPress?: () => void;
  disabled?: boolean;
}) {
  return (
    <Tooltip {...tooltip}>
      <TooltipTrigger testID="trigger" onPress={onPress} disabled={disabled}>
        <Text>Send</Text>
      </TooltipTrigger>
      <TooltipContent testID="tip" {...content}>
        <Text>Send message</Text>
      </TooltipContent>
    </Tooltip>
  );
}

function trigger(): HTMLElement {
  return screen.getByTestId("trigger");
}

function tip(): HTMLElement | null {
  return screen.queryByTestId("tip");
}

function place(node: HTMLElement, rect: Rect) {
  node.getBoundingClientRect = () =>
    ({ ...rect, x: rect.left, y: rect.top, right: 0, bottom: 0, toJSON: () => rect }) as DOMRect;
}

function hover(node: HTMLElement) {
  act(() => {
    node.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
  });
}

function unhover(node: HTMLElement) {
  act(() => {
    node.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" }));
  });
}

/** Lets the trigger's measurement, which react-native-web defers by a tick, arrive. */
async function measured() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0); // virtual time
  });
}

/** Reports the tooltip's own size, as its resize observer would. */
function sizeTip(width: number, height: number) {
  const handler = (tip() as unknown as Record<string, unknown>).__reactLayoutHandler;
  if (typeof handler !== "function") throw new Error("The tooltip has no layout handler");
  act(() => handler({ nativeEvent: { layout: { x: 0, y: 0, width, height } } }));
}

/** Opens the tooltip over a trigger at `rect` and returns where its 80×20 content was put. */
async function positionFor(rect: Rect, content: ContentProps = {}) {
  render(<Tip content={content} />);
  place(trigger(), rect);
  hover(trigger());
  await measured();
  sizeTip(80, 20);
  const position = { left: tip()?.style.left, top: tip()?.style.top };
  cleanup();
  return position;
}

const MIDDLE: Rect = { left: 400, top: 300, width: 100, height: 40 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("React", React);
  env.compact = false;
  // Tests start from pointer input, whatever an earlier test left behind.
  window.dispatchEvent(new MouseEvent("mousedown"));
  // jsdom lays nothing out; give the window the size its viewport claims.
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
});

describe("tooltip visibility on desktop", () => {
  it("shows its content while the trigger is hovered, in the overlay root", () => {
    render(<Tip />);
    expect(tip()).toBeNull();

    hover(trigger());
    expect(tip()?.textContent).toBe("Send message");
    expect(document.getElementById("overlay-root")?.contains(tip())).toBe(true);

    unhover(trigger());
    expect(tip()).toBeNull();
  });

  it("waits out its delay before opening, and a hover that ends first never opens it", () => {
    render(<Tip delayDuration={300} />);

    hover(trigger());
    act(() => {
      vi.advanceTimersByTime(299); // virtual time
    });
    expect(tip()).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1); // virtual time
    });
    expect(tip()).not.toBeNull();

    unhover(trigger());
    hover(trigger());
    unhover(trigger());
    act(() => {
      vi.advanceTimersByTime(1_000); // virtual time
    });
    expect(tip()).toBeNull();
  });

  it("opens on keyboard focus but not when focus arrives after a pointer press", () => {
    render(<Tip />);

    fireEvent.focus(trigger());
    expect(tip()).toBeNull();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    fireEvent.focus(trigger());
    expect(tip()).not.toBeNull();

    fireEvent.blur(trigger());
    expect(tip()).toBeNull();
  });

  it("closes when the trigger is pressed, after running the trigger's own press", () => {
    const onPress = vi.fn();
    render(<Tip onPress={onPress} />);
    hover(trigger());
    expect(tip()).not.toBeNull();

    fireEvent.click(trigger());

    expect(onPress).toHaveBeenCalledOnce();
    expect(tip()).toBeNull();
  });

  it("stays closed for a disabled trigger", () => {
    render(<Tip disabled />);

    hover(trigger());
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    fireEvent.focus(trigger());

    expect(tip()).toBeNull();
  });

  it("stays closed when turned off for desktop", () => {
    render(<Tip enabledOnDesktop={false} />);

    hover(trigger());

    expect(tip()).toBeNull();
  });

  it("follows a controlled open state instead of the pointer", () => {
    const { rerender } = render(<Tip open />);
    expect(tip()).not.toBeNull();

    unhover(trigger());
    expect(tip()).not.toBeNull();

    rerender(<Tip open={false} />);
    hover(trigger());
    expect(tip()).toBeNull();
  });
});

describe("tooltip visibility on compact screens", () => {
  beforeEach(() => {
    env.compact = true;
  });

  it("is off unless enabled for mobile", () => {
    const onPress = vi.fn();
    render(<Tip onPress={onPress} />);

    hover(trigger());
    fireEvent.click(trigger());

    expect(tip()).toBeNull();
    expect(onPress).toHaveBeenCalledOnce();
  });

  it("opens on press when enabled for mobile", () => {
    render(<Tip enabledOnMobile />);

    fireEvent.click(trigger());

    expect(tip()?.textContent).toBe("Send message");
  });
});

describe("tooltip placement", () => {
  it("stays off-screen until both the trigger and its own size are known", async () => {
    render(<Tip />);
    place(trigger(), MIDDLE);
    hover(trigger());
    expect(tip()?.style.left).toBe("-9999px");

    await measured();
    expect(tip()?.style.top).toBe("-9999px");

    sizeTip(80, 20);
    expect(tip()?.style.left).toBe("410px");
    expect(tip()?.style.top).toBe("274px");
  });

  it("sits on the requested side of the trigger, centred on it, at the given offset", async () => {
    expect(await positionFor(MIDDLE)).toEqual({ left: "410px", top: "274px" });
    expect(await positionFor(MIDDLE, { side: "bottom" })).toEqual({ left: "410px", top: "346px" });
    expect(await positionFor(MIDDLE, { side: "left" })).toEqual({ left: "314px", top: "310px" });
    expect(await positionFor(MIDDLE, { side: "right" })).toEqual({ left: "506px", top: "310px" });
    expect(await positionFor(MIDDLE, { side: "bottom", offset: 20 })).toEqual({
      left: "410px",
      top: "360px",
    });
  });

  it("aligns to the trigger's start or end edge when asked", async () => {
    expect(await positionFor(MIDDLE, { side: "bottom", align: "start" })).toEqual({
      left: "400px",
      top: "346px",
    });
    expect(await positionFor(MIDDLE, { side: "bottom", align: "end" })).toEqual({
      left: "420px",
      top: "346px",
    });
    expect(await positionFor(MIDDLE, { side: "right", align: "end" })).toEqual({
      left: "506px",
      top: "320px",
    });
  });

  it("flips to the opposite side when the requested one has no room and the other has more", async () => {
    // The window is 1024×768.
    expect(await positionFor({ ...MIDDLE, top: 10 }, { side: "top" })).toEqual({
      left: "410px",
      top: "56px",
    });
    expect(await positionFor({ ...MIDDLE, top: 720 }, { side: "bottom" })).toEqual({
      left: "410px",
      top: "694px",
    });
    expect(await positionFor({ ...MIDDLE, left: 20 }, { side: "left" })).toEqual({
      left: "126px",
      top: "310px",
    });
    expect(await positionFor({ ...MIDDLE, left: 900 }, { side: "right" })).toEqual({
      left: "814px",
      top: "310px",
    });
  });

  it("keeps an 8px margin from the window's edges", async () => {
    expect(await positionFor({ left: 0, top: 300, width: 20, height: 20 })).toEqual({
      left: "8px",
      top: "274px",
    });
    expect(
      await positionFor({ left: 1_010, top: 300, width: 10, height: 20 }, { side: "bottom" }),
    ).toEqual({ left: "936px", top: "326px" });
    expect(
      await positionFor({ left: 400, top: 0, width: 100, height: 4 }, { side: "left" }),
    ).toEqual({ left: "314px", top: "8px" });
  });

  it("caps the tooltip's width", () => {
    render(<Tip content={{ maxWidth: 160 }} />);
    hover(trigger());
    expect(tip()?.style.maxWidth).toBe("160px");
    cleanup();

    render(<Tip />);
    hover(trigger());
    expect(tip()?.style.maxWidth).toBe("280px");
  });
});

describe("TooltipTrigger asChild", () => {
  it("anchors to a plain DOM element and keeps that element's own handlers and ref", async () => {
    const onMouseEnter = vi.fn();
    const linkRef = createRef<HTMLAnchorElement>();
    render(
      <Tooltip>
        <TooltipTrigger asChild>
          <a ref={linkRef} href="https://example.test" onMouseEnter={onMouseEnter}>
            docs
          </a>
        </TooltipTrigger>
        <TooltipContent testID="tip" side="bottom">
          <Text>Open the docs</Text>
        </TooltipContent>
      </Tooltip>,
    );
    const link = screen.getByText("docs");
    expect(linkRef.current).toBe(link);
    place(link, { left: 200, top: 100, width: 60, height: 18 });

    fireEvent.mouseEnter(link);
    await measured();
    sizeTip(80, 20);

    expect(onMouseEnter).toHaveBeenCalledOnce();
    expect(tip()?.textContent).toBe("Open the docs");
    expect(tip()?.style.left).toBe("190px");
    expect(tip()?.style.top).toBe("124px");

    fireEvent.mouseLeave(link);
    expect(tip()).toBeNull();
  });

  it("hands the trigger node to a callback ref and to a custom ref prop", () => {
    const callbackRef = vi.fn();
    const triggerRef = vi.fn();
    function Custom({ triggerRef: setRef }: { triggerRef?: (node: HTMLElement | null) => void }) {
      return <button type="button" ref={setRef} data-testid="custom" />;
    }
    render(
      <>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" ref={callbackRef} data-testid="plain" />
          </TooltipTrigger>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild triggerRefProp="triggerRef">
            <Custom triggerRef={triggerRef} />
          </TooltipTrigger>
        </Tooltip>
      </>,
    );

    expect(callbackRef).toHaveBeenCalledWith(screen.getByTestId("plain"));
    expect(triggerRef).toHaveBeenCalledWith(screen.getByTestId("custom"));
  });

  it("rejects a child that is not an element", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() =>
      render(
        <Tooltip>
          <TooltipTrigger asChild>plain text</TooltipTrigger>
        </Tooltip>,
      ),
    ).toThrow(/single React element child/);
    vi.restoreAllMocks();
  });
});

describe("tooltip parts outside a Tooltip", () => {
  it("say which part was used without its Tooltip", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => render(<TooltipTrigger>x</TooltipTrigger>)).toThrow(
      "TooltipTrigger must be used within <Tooltip />",
    );
    expect(() => render(<TooltipContent>x</TooltipContent>)).toThrow(
      "TooltipContent must be used within <Tooltip />",
    );
    vi.restoreAllMocks();
  });
});
