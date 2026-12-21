// @vitest-environment jsdom
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { DesktopWindowControls } from "./window-controls";

const desktop = vi.hoisted(() => ({
  controls: { visible: true, mode: "custom-windows" as string | null, isMaximized: false },
  minimize: vi.fn(async () => {}),
  toggleMaximize: vi.fn(async () => {}),
  close: vi.fn(async () => {}),
}));

vi.mock("@/desktop/electron/window", () => ({
  minimizeDesktopWindow: desktop.minimize,
  toggleDesktopMaximize: desktop.toggleMaximize,
  closeDesktopWindow: desktop.close,
}));
vi.mock("@/desktop/desktop-window", () => ({
  useCustomDesktopWindowControls: () => desktop.controls,
}));
// The shared SVG stub draws nothing; these keep the shapes so each glyph can be told apart.
vi.mock("react-native-svg", () => ({
  default: ({ children, width }: { children: ReactNode; width: number }) => (
    <svg width={width}>{children}</svg>
  ),
  Line: (props: { stroke: string; strokeWidth: number }) => (
    <line stroke={props.stroke} strokeWidth={props.strokeWidth} />
  ),
  Rect: (props: { stroke: string; width: number }) => (
    <rect stroke={props.stroke} width={props.width} />
  ),
}));

beforeEach(async () => {
  await i18n.changeLanguage("en");
  desktop.controls = { visible: true, mode: "custom-windows", isMaximized: false };
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function glyph(label: string) {
  const svg = screen.getByLabelText(label).querySelector("svg") as SVGElement;
  return {
    size: svg.getAttribute("width"),
    lines: svg.querySelectorAll("line").length,
    rects: svg.querySelectorAll("rect").length,
    stroke: svg.querySelector("line, rect")?.getAttribute("stroke"),
    strokeWidth: svg.querySelector("line")?.getAttribute("stroke-width"),
  };
}

describe("DesktopWindowControls", () => {
  it("draws nothing where the platform supplies its own window controls", () => {
    desktop.controls = { visible: false, mode: "custom-windows", isMaximized: false };
    const hidden = render(<DesktopWindowControls />);
    expect(hidden.container.childElementCount).toBe(0);
    hidden.unmount();

    desktop.controls = { visible: true, mode: null, isMaximized: false };
    const noMode = render(<DesktopWindowControls />);
    expect(noMode.container.childElementCount).toBe(0);
  });

  it("minimizes, maximizes and closes the window", () => {
    render(<DesktopWindowControls />);
    fireEvent.click(screen.getByLabelText("Minimize window"));
    expect(desktop.minimize).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText("Maximize window"));
    expect(desktop.toggleMaximize).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText("Close window"));
    expect(desktop.close).toHaveBeenCalledTimes(1);
  });

  it("offers Restore, with the overlapping-windows glyph, while maximized", () => {
    const view = render(<DesktopWindowControls />);
    expect(screen.queryByLabelText("Restore window")).toBeNull();
    expect(glyph("Maximize window")).toMatchObject({ lines: 0, rects: 1 });

    desktop.controls = { visible: true, mode: "custom-windows", isMaximized: true };
    view.rerender(<DesktopWindowControls />);
    expect(screen.queryByLabelText("Maximize window")).toBeNull();
    expect(glyph("Restore window")).toMatchObject({ lines: 2, rects: 1 });
    fireEvent.click(screen.getByLabelText("Restore window"));
    expect(desktop.toggleMaximize).toHaveBeenCalledTimes(1);
  });

  it("gives each control its own glyph", () => {
    render(<DesktopWindowControls />);
    expect(glyph("Minimize window")).toMatchObject({ lines: 1, rects: 0 });
    expect(glyph("Close window")).toMatchObject({ lines: 2, rects: 0 });
  });

  it("turns the close glyph white on its red hover, and leaves the others muted", () => {
    render(<DesktopWindowControls />);
    const muted = glyph("Close window").stroke;
    expect(muted).not.toBe("#ffffff");

    fireEvent.pointerEnter(screen.getByLabelText("Close window"), { pointerType: "mouse" });
    expect(glyph("Close window").stroke).toBe("#ffffff");
    fireEvent.pointerLeave(screen.getByLabelText("Close window"), { pointerType: "mouse" });
    expect(glyph("Close window").stroke).toBe(muted);

    fireEvent.pointerEnter(screen.getByLabelText("Minimize window"), { pointerType: "mouse" });
    expect(glyph("Minimize window").stroke).toBe(muted);
  });

  it("sizes the controls for the window chrome they stand in for", () => {
    const view = render(<DesktopWindowControls />);
    const windows = {
      glyph: glyph("Close window"),
      width: screen.getByLabelText("Close window").style.width,
    };
    expect(windows).toEqual({
      glyph: expect.objectContaining({ size: "16", strokeWidth: "1" }),
      width: "46px",
    });

    desktop.controls = { visible: true, mode: "custom-linux", isMaximized: false };
    view.rerender(<DesktopWindowControls />);
    expect(glyph("Close window")).toMatchObject({ size: "14", strokeWidth: "1.5" });
    expect(screen.getByLabelText("Close window").style.width).toBe("36px");
  });
});
