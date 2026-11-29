/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutChangeEvent } from "react-native";
import type { TerminalCell } from "@ait/protocol/messages";
import type { TerminalViewportState } from "./headless-terminal-state";
import type { TerminalGridCellMetrics } from "./terminal-grid-metrics";
import { TerminalGridView } from "./terminal-grid-view.native";

type LayoutHandler = (event: LayoutChangeEvent) => void;

const harness = vi.hoisted(() => ({
  containerLayout: null as LayoutHandler | null,
  measureLayout: null as LayoutHandler | null,
}));

// jsdom has no layout engine: the test reports the container size and the measured probe text
// through the onLayout handlers the grid registers.
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    // The grid only draws with fonts the device ships; resolve them as an iPhone would.
    Platform: {
      ...actual.Platform,
      OS: "ios",
      select: <T,>(options: { ios?: T; default?: T }) => options.ios ?? options.default,
    },
    View: ({ onLayout, ...props }: React.ComponentProps<typeof actual.View>) => {
      if (onLayout) harness.containerLayout = onLayout;
      return <actual.View {...props} />;
    },
    Text: ({ onLayout, ...props }: React.ComponentProps<typeof actual.Text>) => {
      if (onLayout) harness.measureLayout = onLayout;
      return <actual.Text {...props} />;
    },
  };
});
// The shared stub renders nothing; draw real SVG nodes so the glyph geometry can be read back.
vi.mock("react-native-svg", () => ({
  default: (props: { children?: React.ReactNode; viewBox?: string; width?: number }) => (
    <svg data-testid="glyph-svg" viewBox={props.viewBox} width={props.width}>
      {props.children}
    </svg>
  ),
  G: (props: { children?: React.ReactNode; stroke?: string }) => (
    <g stroke={props.stroke}>{props.children}</g>
  ),
  Path: (props: { d?: string; transform?: string; strokeWidth?: number }) => (
    <path d={props.d} strokeWidth={props.strokeWidth} transform={props.transform} />
  ),
}));

const THEME = { background: "rgb(10, 20, 30)", foreground: "rgb(200, 200, 200)" };

function cells(text: string, style: Partial<TerminalCell> = {}): TerminalCell[] {
  return Array.from(text, (char) => ({ char, ...style }) as TerminalCell);
}

function viewportState(
  grid: TerminalCell[][],
  overrides: Partial<TerminalViewportState> = {},
): TerminalViewportState {
  return {
    rows: grid.length,
    cols: Math.max(0, ...grid.map((row) => row.length)),
    firstRow: 0,
    oldestRow: 0,
    newestRow: grid.length - 1,
    grid,
    cursor: { row: 0, col: 0 },
    ...overrides,
  } as TerminalViewportState;
}

function layout(width: number, height: number): LayoutChangeEvent {
  return { nativeEvent: { layout: { x: 0, y: 0, width, height } } } as LayoutChangeEvent;
}

function reportContainer(width: number, height: number): void {
  act(() => harness.containerLayout?.(layout(width, height)));
}

function reportProbeText(width: number, height: number): void {
  act(() => harness.measureLayout?.(layout(width, height)));
}

function row(index: number): HTMLElement {
  return screen.getByTestId(`terminal-row-${index}`);
}

/** The grid is the only child of the clipping container. */
function gridElement(container: HTMLElement): HTMLElement {
  return container.firstElementChild?.firstElementChild as HTMLElement;
}

/** The cursor is the last grid child and is the only one positioned with a transform. */
function cursorElement(container: HTMLElement): HTMLElement | null {
  const last = gridElement(container).lastElementChild as HTMLElement | null;
  return last && last.style.transform ? last : null;
}

describe("TerminalGridView", () => {
  beforeEach(() => {
    harness.containerLayout = null;
    harness.measureLayout = null;
  });

  afterEach(() => {
    cleanup();
  });

  it("draws one accessible row per grid line, sized from the estimated cell metrics", () => {
    const { container } = render(
      <TerminalGridView
        state={viewportState([cells("hello   "), cells("        "), cells("ok      ")])}
        xtermTheme={THEME}
      />,
    );

    expect(row(0).getAttribute("aria-label")).toBe("hello");
    expect(row(0).textContent).toBe("hello   ");
    expect(row(2).getAttribute("aria-label")).toBe("ok");
    // A blank line has nothing to announce.
    expect(row(1).getAttribute("aria-label") ?? "").toBe("");
    // 12px font before measurement: 7px wide, 16px tall cells.
    expect(gridElement(container).style.width).toBe("56px");
    expect(gridElement(container).style.height).toBe("48px");
    expect(row(0).style.height).toBe("16px");
  });

  it("paints the theme background and places the cursor on its cell", () => {
    const { container } = render(
      <TerminalGridView
        state={viewportState([cells("abcd"), cells("efgh")], { cursor: { row: 1, col: 2 } })}
        xtermTheme={{ ...THEME, cursor: "rgb(255, 0, 0)" }}
      />,
    );

    const root = container.firstElementChild as HTMLElement;
    const cursor = cursorElement(container);
    expect(root.style.backgroundColor).toBe("rgb(10, 20, 30)");
    expect(cursor?.style.backgroundColor).toBe("rgb(255, 0, 0)");
    expect(cursor?.style.transform).toBe("translateX(14px) translateY(16px)");
    expect(cursor?.style.width).toBe("7px");
    expect(cursor?.style.height).toBe("16px");
  });

  it("falls back to the text colour for the cursor and omits a hidden cursor", () => {
    const state = viewportState([cells("abcd")]);
    const { container, rerender } = render(<TerminalGridView state={state} xtermTheme={THEME} />);

    expect(cursorElement(container)?.style.backgroundColor).toBe("rgb(200, 200, 200)");

    rerender(
      <TerminalGridView
        state={{ ...state, cursor: { row: 0, col: 0, hidden: true } }}
        xtermTheme={THEME}
      />,
    );

    expect(cursorElement(container)).toBeNull();
  });

  it("adopts the measured cell size, reports it once, and lays the grid out with it", () => {
    const onCellMetricsChange = vi.fn<(metrics: TerminalGridCellMetrics) => void>();
    const { container } = render(
      <TerminalGridView
        state={viewportState([cells("abcd"), cells("efgh")], { cursor: { row: 1, col: 3 } })}
        xtermTheme={THEME}
        fontSize={15}
        onCellMetricsChange={onCellMetricsChange}
      />,
    );

    // The probe is ten characters wide.
    reportProbeText(90, 21);

    expect(onCellMetricsChange).toHaveBeenCalledTimes(1);
    expect(onCellMetricsChange).toHaveBeenCalledWith({ cellWidth: 9, cellHeight: 21 });
    expect(gridElement(container).style.width).toBe("36px");
    expect(gridElement(container).style.height).toBe("42px");
    expect(row(1).style.height).toBe("21px");
    expect(cursorElement(container)?.style.transform).toBe("translateX(27px) translateY(21px)");

    reportProbeText(90, 21);
    expect(onCellMetricsChange).toHaveBeenCalledTimes(1);

    reportProbeText(100, 21);
    expect(onCellMetricsChange).toHaveBeenLastCalledWith({ cellWidth: 10, cellHeight: 21 });
  });

  it("never reports a cell smaller than one pixel", () => {
    const onCellMetricsChange = vi.fn<(metrics: TerminalGridCellMetrics) => void>();
    render(
      <TerminalGridView
        state={viewportState([cells("ab")])}
        onCellMetricsChange={onCellMetricsChange}
      />,
    );

    reportProbeText(0, 0);

    expect(onCellMetricsChange).toHaveBeenCalledWith({ cellWidth: 1, cellHeight: 1 });
  });

  it("clips columns that do not fit the container", () => {
    const { container } = render(
      <TerminalGridView state={viewportState([cells("abcdefgh")])} xtermTheme={THEME} />,
    );
    expect(row(0).textContent).toBe("abcdefgh");

    // 7px cells: 38px shows five whole columns.
    reportContainer(38, 100);
    expect(row(0).textContent).toBe("abcde");
    expect(gridElement(container).style.width).toBe("35px");

    // Narrower than one cell still shows one column.
    reportContainer(3, 100);
    expect(row(0).textContent).toBe("a");

    reportContainer(0, 100);
    expect(row(0).textContent).toBe("");

    // Wider than the terminal never invents columns.
    reportContainer(500, 100);
    expect(row(0).textContent).toBe("abcdefgh");
    expect(gridElement(container).style.width).toBe("56px");
  });

  it("keeps the same layout when the container reports an unchanged size", () => {
    render(<TerminalGridView state={viewportState([cells("abcdefgh")])} xtermTheme={THEME} />);

    reportContainer(38, 100);
    const firstRow = row(0);
    reportContainer(38, 100);

    expect(row(0)).toBe(firstRow);
    expect(row(0).textContent).toBe("abcde");
  });

  it("groups cells into runs that carry their text style and width", () => {
    render(
      <TerminalGridView
        state={viewportState([
          [
            ...cells("ab"),
            ...cells("CD", { bold: true, italic: true }),
            ...cells("e", { inverse: true }),
          ],
        ])}
        xtermTheme={THEME}
        fontFamily="'Courier New', monospace"
        fontSize={12}
      />,
    );

    const runs = Array.from(row(0).children) as HTMLElement[];
    expect(runs.map((run) => run.textContent)).toEqual(["ab", "CD", "e"]);
    expect(runs.map((run) => run.style.width)).toEqual(["14px", "14px", "7px"]);

    const [plain, bold, inverse] = runs.map((run) => run.firstElementChild as HTMLElement);
    expect(plain.style.color).toBe("rgb(200, 200, 200)");
    expect(plain.style.fontFamily).toBe("Courier New");
    expect(plain.style.fontSize).toBe("12px");
    expect(plain.style.lineHeight).toBe("16px");
    expect(bold.style.fontWeight).toBe("700");
    expect(bold.style.fontStyle).toBe("italic");
    // Inverse video swaps the text colour onto the cell background.
    expect(inverse.style.color).toBe("rgb(10, 20, 30)");
    expect(runs[2].style.backgroundColor).toBe("rgb(200, 200, 200)");
  });

  it("falls back to a font the device has when the requested family is not installed", () => {
    render(
      <TerminalGridView
        state={viewportState([cells("a")])}
        xtermTheme={THEME}
        fontFamily="Totally Missing Mono"
      />,
    );

    const text = row(0).firstElementChild?.firstElementChild as HTMLElement;
    expect(text.style.fontFamily).toBe("Menlo");
  });

  it("highlights the selected cells of the visible rows", () => {
    render(
      <TerminalGridView
        // The viewport starts at buffer row 10, so the selection covers "cd" of the first line.
        state={viewportState([cells("abcdef"), cells("ghijkl")], { firstRow: 10 })}
        xtermTheme={THEME}
        selection={{ start: { row: 10, col: 2 }, end: { row: 10, col: 3 }, coordinateEpoch: 0 }}
      />,
    );

    const runs = Array.from(row(0).children) as HTMLElement[];
    expect(runs.map((run) => run.textContent)).toEqual(["ab", "cd", "ef"]);
    expect(runs[1].style.backgroundColor).toBe("rgb(255, 255, 0)");
    expect((runs[1].firstElementChild as HTMLElement).style.color).toBe("rgb(0, 0, 0)");
    expect(runs[0].style.backgroundColor).toBe("");
    expect(Array.from(row(1).children).map((run) => run.textContent)).toEqual(["ghijkl"]);
  });

  it("draws block elements as filled rectangles scaled to the cell", () => {
    render(
      <TerminalGridView
        state={viewportState([[...cells("▄▌", { dim: true }), ...cells("x")]])}
        xtermTheme={THEME}
      />,
    );
    reportProbeText(100, 20);

    const [glyphRun, textRun] = Array.from(row(0).children) as HTMLElement[];
    expect(glyphRun.style.width).toBe("20px");
    expect(textRun.textContent).toBe("x");
    // The glyph run draws shapes instead of text, but keeps the characters for accessibility.
    expect(glyphRun.textContent).toBe("");
    expect(row(0).getAttribute("aria-label")).toBe("▄▌x");

    const glyphLayer = glyphRun.firstElementChild as HTMLElement;
    expect(glyphLayer.style.opacity).toBe("0.65");
    const rects = (Array.from(glyphLayer.children) as HTMLElement[]).filter(
      (child) => child.tagName === "DIV",
    );
    // Lower half block in the first cell, left half block in the second.
    expect(
      rects.map((rect) => [
        rect.style.left,
        rect.style.top,
        rect.style.width,
        rect.style.height,
        rect.style.backgroundColor,
      ]),
    ).toEqual([
      ["0px", "10px", "10px", "10px", "rgb(200, 200, 200)"],
      ["10px", "0px", "5px", "20px", "rgb(200, 200, 200)"],
    ]);
    expect(glyphLayer.querySelectorAll("path")).toHaveLength(0);
  });

  it("draws box-drawing characters as stroked paths positioned per cell", () => {
    render(<TerminalGridView state={viewportState([cells("┌━")])} xtermTheme={THEME} />);
    reportProbeText(100, 20);

    const svg = screen.getByTestId("glyph-svg");
    expect(svg.getAttribute("viewBox")).toBe("0 0 20 20");
    expect(svg.getAttribute("width")).toBe("20");
    expect(svg.querySelector("g")?.getAttribute("stroke")).toBe("rgb(200, 200, 200)");
    expect(
      Array.from(svg.querySelectorAll("path")).map((path) => [
        path.getAttribute("d"),
        path.getAttribute("stroke-width"),
        path.getAttribute("transform"),
      ]),
    ).toEqual([
      ["M.5,1 L.5,.5 L1,.5", "1", "matrix(10 0 0 20 0 0)"],
      ["M0,.5 L1,.5", "3", "matrix(10 0 0 20 10 0)"],
    ]);
    // Path glyphs draw no rectangles.
    const glyphLayer = row(0).firstElementChild?.firstElementChild as HTMLElement;
    expect(Array.from(glyphLayer.children).filter((child) => child.tagName === "DIV")).toEqual([]);
  });

  it("re-renders a row when its content changes and keeps untouched rows", () => {
    const first = cells("one ");
    const second = cells("two ");
    const { rerender } = render(
      <TerminalGridView state={viewportState([first, second])} xtermTheme={THEME} />,
    );
    const untouchedRun = row(1).firstElementChild;

    rerender(
      <TerminalGridView state={viewportState([cells("uno "), second])} xtermTheme={THEME} />,
    );

    expect(row(0).getAttribute("aria-label")).toBe("uno");
    expect(row(1).getAttribute("aria-label")).toBe("two");
    expect(row(1).firstElementChild).toBe(untouchedRun);
  });

  it("restyles every row when the theme changes", () => {
    const state = viewportState([cells("abc")]);
    const { rerender } = render(<TerminalGridView state={state} xtermTheme={THEME} />);

    rerender(
      <TerminalGridView state={state} xtermTheme={{ ...THEME, foreground: "rgb(1, 2, 3)" }} />,
    );

    const text = row(0).firstElementChild?.firstElementChild as HTMLElement;
    expect(text.style.color).toBe("rgb(1, 2, 3)");
  });
});
