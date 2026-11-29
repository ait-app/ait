// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChecksRing } from "./checks-ring";
import { summarizeChecks } from "./checks-summary";
import type { PrPaneCheck } from "./data";

vi.mock("react-native-svg", () => ({
  default: ({
    children,
    width,
    height,
    viewBox,
  }: {
    children: ReactNode;
    width: number;
    height: number;
    viewBox: string;
  }) => (
    <svg width={width} height={height} viewBox={viewBox}>
      {children}
    </svg>
  ),
  Circle: ({
    stroke,
    strokeDasharray,
    strokeDashoffset,
  }: {
    stroke: string;
    strokeDasharray?: string;
    strokeDashoffset?: number;
  }) => (
    <circle stroke={stroke} strokeDasharray={strokeDasharray} strokeDashoffset={strokeDashoffset} />
  ),
}));

const CIRCUMFERENCE = 2 * Math.PI * 8.5;
const SUCCESS = "#15803d";
const DANGER = "#b91c1c";
const WARNING = "#d97706";

function checks(statuses: PrPaneCheck["status"][]): PrPaneCheck[] {
  return statuses.map((status, index) => ({
    provider: "github",
    name: `check-${index}`,
    status,
    url: `https://ci.example.com/${index}`,
  }));
}

function renderRing(statuses: PrPaneCheck["status"][], size = 20) {
  const { container } = render(
    <ChecksRing summary={summarizeChecks(checks(statuses))} size={size} />,
  );
  const [track, ...segments] = [...container.querySelectorAll("circle")];
  return {
    svg: container.querySelector("svg"),
    track,
    segments: segments.map((segment) => {
      const [dash, gap] = (segment.getAttribute("stroke-dasharray") ?? "").split(" ").map(Number);
      return {
        stroke: segment.getAttribute("stroke"),
        dash,
        gap,
        offset: Number(segment.getAttribute("stroke-dashoffset")),
      };
    }),
  };
}

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ChecksRing", () => {
  it("draws only the track when there are no checks", () => {
    const ring = renderRing([], 24);

    expect(ring.svg?.getAttribute("width")).toBe("24");
    expect(ring.svg?.getAttribute("viewBox")).toBe("0 0 20 20");
    expect(ring.track.getAttribute("stroke")).toBe("#e4e4e7");
    expect(ring.segments).toEqual([]);
  });

  it("closes the circle without a gap when every check shares one status", () => {
    const ring = renderRing(["success", "success"]);

    expect(ring.segments).toHaveLength(1);
    expect(ring.segments[0].stroke).toBe(SUCCESS);
    expect(ring.segments[0].dash).toBeCloseTo(CIRCUMFERENCE);
    expect(ring.segments[0].gap).toBeCloseTo(0);
    expect(ring.segments[0].offset).toBeCloseTo(0);
  });

  it("gives each status its share of the circle, worst first, with a gap between", () => {
    const ring = renderRing(["success", "success", "failure", "pending"]);

    expect(ring.segments.map((segment) => segment.stroke)).toEqual([DANGER, WARNING, SUCCESS]);
    const quarter = CIRCUMFERENCE / 4;
    expect(ring.segments[0].dash).toBeCloseTo(quarter - 2);
    expect(ring.segments[0].offset).toBeCloseTo(0);
    expect(ring.segments[1].dash).toBeCloseTo(quarter - 2);
    expect(ring.segments[1].offset).toBeCloseTo(-quarter);
    expect(ring.segments[2].dash).toBeCloseTo(2 * quarter - 2);
    expect(ring.segments[2].offset).toBeCloseTo(-2 * quarter);
    for (const segment of ring.segments) {
      expect(segment.dash + segment.gap).toBeCloseTo(CIRCUMFERENCE);
    }
  });

  it("keeps a single failure among many checks visible", () => {
    const ring = renderRing(["failure", ...Array<PrPaneCheck["status"]>(29).fill("success")]);

    // One thirtieth of the circle is narrower than the gap, so the floor applies.
    expect(ring.segments[0].stroke).toBe(DANGER);
    expect(ring.segments[0].dash).toBe(1.5);
  });
});
