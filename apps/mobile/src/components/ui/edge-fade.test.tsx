/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lightTheme } from "@/styles/theme";
import { EdgeFade } from "./edge-fade";
import { SCRIM_WIDTH, TrailingActionScrim } from "./trailing-action-scrim";

// The shared stub draws nothing; these tests read the gradient, so draw real SVG elements.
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

interface Gradient {
  id: string;
  from: string;
  to: string;
  stops: { offset: string | null; color: string | null; opacity: string | null }[];
  /** The gradient the rectangle is painted with. */
  fill: string | null;
}

function gradient(container: Element): Gradient {
  const node = container.querySelector("linearGradient");
  if (!node) throw new Error("No gradient was drawn");
  return {
    id: node.id,
    from: `${node.getAttribute("x1")},${node.getAttribute("y1")}`,
    to: `${node.getAttribute("x2")},${node.getAttribute("y2")}`,
    stops: [...node.querySelectorAll("stop")].map((stop) => ({
      offset: stop.getAttribute("offset"),
      color: stop.getAttribute("stop-color"),
      opacity: stop.getAttribute("stop-opacity"),
    })),
    fill: container.querySelector("rect")?.getAttribute("fill") ?? null,
  };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("EdgeFade", () => {
  it("stays solid for the given share from the top edge, then dissolves downward", () => {
    const { container } = render(
      <EdgeFade edge="top" solidFraction={0.4} backdrop="surface0" style={{ height: 32 }} />,
    );

    const fade = gradient(container);
    const color = lightTheme.colors.surface0;
    expect(fade.from).toBe("0%,0%");
    expect(fade.to).toBe("0%,100%");
    expect(fade.stops).toEqual([
      { offset: "0", color, opacity: "1" },
      { offset: "0.4", color, opacity: "1" },
      { offset: "1", color, opacity: "0" },
    ]);
  });

  it("dissolves upward from a bottom edge, in the workspace surface's colour", () => {
    const { container } = render(
      <EdgeFade edge="bottom" solidFraction={0.25} backdrop="surfaceWorkspace" style={null} />,
    );

    const fade = gradient(container);
    expect(fade.from).toBe("0%,100%");
    expect(fade.to).toBe("0%,0%");
    expect(fade.stops.map((stop) => stop.color)).toEqual(
      Array(3).fill(lightTheme.colors.surfaceWorkspace),
    );
  });

  it("paints with its own gradient, under an id that is a valid fragment reference", () => {
    const { container } = render(
      <>
        <EdgeFade edge="top" solidFraction={0.4} backdrop="surface0" style={null} />
        <EdgeFade edge="bottom" solidFraction={0.4} backdrop="surface0" style={null} />
      </>,
    );

    const [top, bottom] = [...container.children].map(gradient);
    expect(top.id).toMatch(/^edge-fade-[a-zA-Z0-9_-]+$/);
    expect(top.fill).toBe(`url(#${top.id})`);
    expect(bottom.fill).toBe(`url(#${bottom.id})`);
    expect(bottom.id).not.toBe(top.id);
  });

  it("takes the caller's position and size", () => {
    const { container } = render(
      <EdgeFade edge="top" solidFraction={0.4} backdrop="surface0" style={{ height: 32 }} />,
    );

    const fade = container.firstElementChild as HTMLElement;
    expect(fade.style.height).toBe("32px");
  });
});

describe("TrailingActionScrim", () => {
  it("fades from clear to the row's surface along the trailing edge", () => {
    render(<TrailingActionScrim backdrop="surfaceSidebarHover" testID="scrim" />);

    const scrim = screen.getByTestId("scrim");
    const fade = gradient(scrim);
    const color = lightTheme.colors.surfaceSidebarHover;
    expect(fade.from).toBe("0%,0%");
    expect(fade.to).toBe("100%,0%");
    expect(fade.stops).toEqual([
      { offset: "0%", color, opacity: "0" },
      { offset: "55%", color, opacity: "1" },
      { offset: "100%", color, opacity: "1" },
    ]);
    expect(fade.id).toMatch(/^trailing-action-scrim-[a-zA-Z0-9_-]+$/);
    expect(fade.fill).toBe(`url(#${fade.id})`);
    expect(scrim.style.width).toBe(`${SCRIM_WIDTH}px`);
    expect(scrim.style.right).toBe("0px");
  });

  it("matches whichever surface the row names", () => {
    const backdrops = [
      "surface0",
      "surface1",
      "surface2",
      "surfaceSidebar",
      "surfaceSidebarSelected",
    ] as const;
    for (const backdrop of backdrops) {
      render(<TrailingActionScrim backdrop={backdrop} testID={backdrop} />);
    }

    // The fixture theme overrides the numbered surfaces; the sidebar ones come from the theme.
    expect(gradient(screen.getByTestId("surface1")).stops[0].color).toBe("#fafafa");
    expect(gradient(screen.getByTestId("surface2")).stops[0].color).toBe("#f4f4f5");
    expect(gradient(screen.getByTestId("surface0")).stops[0].color).toBe(
      lightTheme.colors.surface0,
    );
    expect(gradient(screen.getByTestId("surfaceSidebar")).stops[0].color).toBe(
      lightTheme.colors.surfaceSidebar,
    );
    expect(gradient(screen.getByTestId("surfaceSidebarSelected")).stops[0].color).toBe(
      lightTheme.colors.surfaceSidebarSelected,
    );
  });
});
