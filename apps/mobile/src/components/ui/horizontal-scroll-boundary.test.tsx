/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import type { LayoutChangeEvent, NativeScrollEvent } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lightTheme } from "@/styles/theme";
import {
  HorizontalScrollBoundaryShades,
  useHorizontalScrollBoundary,
} from "./horizontal-scroll-boundary";

// Shared values keep their identity; animated styles are read when the component renders, so a
// test re-renders after moving the scroll position.
vi.mock("react-native-reanimated", async () => {
  const { View } = await import("react-native");
  const { useRef } = await import("react");
  return {
    default: { View },
    useSharedValue: <T,>(initial: T) => useRef({ value: initial }).current,
    useAnimatedStyle: <T,>(factory: () => T) => factory(),
    useAnimatedScrollHandler: <T,>(handler: T) => handler,
  };
});
vi.mock("react-native-svg", async () => {
  const { createElement } = await import("react");
  const element =
    (tag: string) =>
    ({ children, ...props }: { children?: React.ReactNode }) =>
      createElement(tag, props, children);
  return {
    default: element("svg"),
    Defs: element("defs"),
    LinearGradient: element("linearGradient"),
    Rect: element("rect"),
    Stop: element("stop"),
  };
});

type Boundary = ReturnType<typeof useHorizontalScrollBoundary>;
type ScrollHandler = (event: NativeScrollEvent) => void;

let boundary: Boundary;

function Strip({
  visible = true,
  backdrop = "surface",
  testIDPrefix,
}: {
  visible?: boolean;
  backdrop?: "surface" | "sidebar";
  testIDPrefix?: string;
}) {
  boundary = useHorizontalScrollBoundary();
  return (
    <HorizontalScrollBoundaryShades
      visible={visible}
      backdrop={backdrop}
      leftStyle={boundary.leftShadeStyle}
      rightStyle={boundary.rightShadeStyle}
      testIDPrefix={testIDPrefix}
    />
  );
}

function layout(width: number) {
  boundary.onLayout({
    nativeEvent: { layout: { x: 0, y: 0, width, height: 36 } },
  } as LayoutChangeEvent);
}

function scrollTo(x: number, viewport: number, content: number) {
  (boundary.onScroll as unknown as ScrollHandler)({
    contentOffset: { x, y: 0 },
    layoutMeasurement: { width: viewport, height: 36 },
    contentSize: { width: content, height: 36 },
  } as NativeScrollEvent);
}

function shades(prefix = "horizontal-scroll-boundary") {
  return {
    left: screen.getByTestId(`${prefix}-left`).style.opacity,
    right: screen.getByTestId(`${prefix}-right`).style.opacity,
  };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("horizontal scroll boundary", () => {
  it("shows no shade while the content fits", () => {
    const { rerender } = render(<Strip />);
    expect(shades()).toEqual({ left: "0", right: "0" });

    layout(300);
    boundary.onContentSizeChange(300);
    rerender(<Strip />);

    expect(shades()).toEqual({ left: "0", right: "0" });
  });

  it("shades the trailing edge once the content is wider than the viewport", () => {
    const { rerender } = render(<Strip />);

    layout(300);
    boundary.onContentSizeChange(800);
    rerender(<Strip />);

    expect(shades()).toEqual({ left: "0", right: "1" });
  });

  it("shades both edges mid-scroll and only the leading edge at the end", () => {
    const { rerender } = render(<Strip />);

    scrollTo(120, 300, 800);
    rerender(<Strip />);
    expect(shades()).toEqual({ left: "1", right: "1" });

    scrollTo(500, 300, 800);
    rerender(<Strip />);
    expect(shades()).toEqual({ left: "1", right: "0" });
  });

  it("treats a sub-pixel offset from either edge as resting on it", () => {
    const { rerender } = render(<Strip />);

    scrollTo(1, 300, 800);
    rerender(<Strip />);
    expect(shades().left).toBe("0");

    scrollTo(499, 300, 800);
    rerender(<Strip />);
    expect(shades().right).toBe("0");
  });

  it("fades each shade in proportion to the content hidden at that edge", () => {
    const { rerender } = render(<Strip />);
    scrollTo(13, 300, 800);
    rerender(<Strip />);
    expect(shades()).toEqual({ left: "0.5", right: "1" });

    scrollTo(487, 300, 800);
    rerender(<Strip />);
    expect(shades()).toEqual({ left: "1", right: "0.5" });
  });

  it("syncs viewport, content and offset metrics directly for web overflow containers", () => {
    const { rerender } = render(<Strip />);

    boundary.sync({ viewport: 300, content: 800, offset: 0 });
    rerender(<Strip />);
    expect(shades()).toEqual({ left: "0", right: "1" });

    boundary.sync({ viewport: 300, content: 800, offset: 120 });
    rerender(<Strip />);
    expect(shades()).toEqual({ left: "1", right: "1" });

    boundary.sync({ viewport: 800, content: 800, offset: 0 });
    rerender(<Strip />);
    expect(shades()).toEqual({ left: "0", right: "0" });
  });

  it("renders no shades when they are turned off", () => {
    const { container } = render(<Strip visible={false} />);

    expect(container.innerHTML).toBe("");
  });

  it("fades each shade toward its own edge, in the colour of the surface behind it", () => {
    render(<Strip backdrop="sidebar" testIDPrefix="tabs" />);

    const gradient = (side: "left" | "right") => {
      const node = screen.getByTestId(`tabs-${side}`).querySelector("linearGradient");
      return {
        from: node?.getAttribute("x1"),
        to: node?.getAttribute("x2"),
        colors: [...(node?.querySelectorAll("stop") ?? [])].map((stop) =>
          stop.getAttribute("stop-color"),
        ),
        opacities: [...(node?.querySelectorAll("stop") ?? [])].map((stop) =>
          stop.getAttribute("stop-opacity"),
        ),
      };
    };
    const sidebar = lightTheme.colors.surfaceSidebar;
    // Solid at the edge it sits on, clear toward the content.
    expect(gradient("left")).toEqual({
      from: "100%",
      to: "0%",
      colors: [sidebar, sidebar],
      opacities: ["0", "1"],
    });
    expect(gradient("right")).toEqual({
      from: "0%",
      to: "100%",
      colors: [sidebar, sidebar],
      opacities: ["0", "1"],
    });
    expect(screen.getByTestId("tabs-left").style.left).toBe("0px");
    expect(screen.getByTestId("tabs-right").style.right).toBe("0px");
  });

  it("uses the pane surface's colour by default", () => {
    render(<Strip />);

    const stop = screen.getByTestId("horizontal-scroll-boundary-left").querySelector("stop");
    expect(stop?.getAttribute("stop-color")).toBe(lightTheme.colors.surface0);
  });
});
