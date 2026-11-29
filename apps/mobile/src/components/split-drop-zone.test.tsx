/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SplitDropZone as WebSplitDropZone } from "./split-drop-zone";
import { SplitDropZone as NativeSplitDropZone } from "./split-drop-zone.native";
import { resolveSplitDropPosition, type SplitDropZonePosition } from "./split-drop-zone-geometry";

interface DroppableInput {
  id: string;
  disabled: boolean;
  data: Record<string, unknown>;
}

const h = vi.hoisted(() => ({
  droppables: [] as DroppableInput[],
  nodes: [] as unknown[],
}));

vi.mock("@dnd-kit/core", () => ({
  useDroppable: (input: DroppableInput) => {
    h.droppables.push(input);
    return { setNodeRef: (node: unknown) => h.nodes.push(node) };
  },
}));

const POSITIONS: SplitDropZonePosition[] = ["left", "right", "top", "bottom", "center"];

/** Which half (or inset whole) of the pane a preview element covers. */
function coverage(element: HTMLElement) {
  const { left, right, top, bottom, width, height } = element.style;
  return { left, right, top, bottom, width, height };
}

const EXPECTED = {
  left: { left: "0px", right: "", top: "0px", bottom: "0px", width: "50%", height: "" },
  right: { left: "", right: "0px", top: "0px", bottom: "0px", width: "50%", height: "" },
  top: { left: "0px", right: "0px", top: "0px", bottom: "", width: "", height: "50%" },
  bottom: { left: "0px", right: "0px", top: "", bottom: "0px", width: "", height: "50%" },
  center: { left: "8px", right: "8px", top: "8px", bottom: "8px", width: "", height: "" },
};

beforeEach(() => {
  h.droppables.length = 0;
  h.nodes.length = 0;
});

afterEach(cleanup);

describe("split drop zone (web)", () => {
  it("registers a disabled droppable and renders nothing while no tab is dragged", () => {
    const { container } = render(<WebSplitDropZone paneId="p1" active={false} preview={null} />);
    expect(container.firstElementChild).toBeNull();
    expect(h.droppables.at(-1)).toEqual({
      id: "split-pane-drop:p1",
      disabled: true,
      data: { kind: "split-pane-drop", paneId: "p1" },
    });
  });

  it("covers the pane as an enabled drop target with no preview until hovered", () => {
    const { container } = render(<WebSplitDropZone paneId="p1" active preview={null} />);
    const overlay = container.firstElementChild as HTMLElement;
    expect(h.droppables.at(-1)?.disabled).toBe(false);
    expect(h.nodes).toContain(overlay);
    expect(overlay.children).toHaveLength(0);
  });

  it("shows no preview for a hover over a different pane", () => {
    const { container } = render(
      <WebSplitDropZone paneId="p1" active preview={{ paneId: "p2", position: "left" }} />,
    );
    expect((container.firstElementChild as HTMLElement).children).toHaveLength(0);
  });

  it.each(POSITIONS)("previews a drop on the %s as a tinted area with a frame", (position) => {
    const { container } = render(
      <WebSplitDropZone paneId="p1" active preview={{ paneId: "p1", position }} />,
    );
    const [fill, frame] = Array.from(
      (container.firstElementChild as HTMLElement).children,
    ) as HTMLElement[];
    expect(coverage(fill!)).toEqual(EXPECTED[position]);
    expect(coverage(frame!)).toEqual(EXPECTED[position]);
    expect(fill!.style.backgroundColor).toBe("rgb(37, 99, 235)");
    expect(frame!.style.borderTopColor.replaceAll(" ", "")).toContain("37,99,235");
  });
});

describe("split drop zone (native)", () => {
  it("renders nothing while no tab is dragged", () => {
    const { container } = render(
      <NativeSplitDropZone
        paneId="p1"
        active={false}
        preview={{ paneId: "p1", position: "left" }}
      />,
    );
    expect(container.firstElementChild).toBeNull();
  });

  it("shows no preview until this pane is hovered", () => {
    const idle = render(<NativeSplitDropZone paneId="p1" active preview={null} />);
    expect((idle.container.firstElementChild as HTMLElement).children).toHaveLength(0);
    idle.unmount();
    const other = render(
      <NativeSplitDropZone paneId="p1" active preview={{ paneId: "p2", position: "top" }} />,
    );
    expect((other.container.firstElementChild as HTMLElement).children).toHaveLength(0);
  });

  it.each(POSITIONS)("previews a drop on the %s", (position) => {
    const { container } = render(
      <NativeSplitDropZone paneId="p1" active preview={{ paneId: "p1", position }} />,
    );
    const previews = Array.from((container.firstElementChild as HTMLElement).children);
    expect(previews).toHaveLength(1);
    expect(coverage(previews[0] as HTMLElement)).toEqual(EXPECTED[position]);
  });
});

describe("split drop position", () => {
  const pane = { width: 400, height: 300 };

  it("treats the middle of the pane as a move into it", () => {
    expect(resolveSplitDropPosition({ ...pane, x: 200, y: 150 })).toBe("center");
    expect(resolveSplitDropPosition({ ...pane, x: 130, y: 100 })).toBe("center");
  });

  it("splits toward the edge the pointer is on", () => {
    expect(resolveSplitDropPosition({ ...pane, x: 10, y: 150 })).toBe("left");
    expect(resolveSplitDropPosition({ ...pane, x: 390, y: 150 })).toBe("right");
    expect(resolveSplitDropPosition({ ...pane, x: 200, y: 10 })).toBe("top");
    expect(resolveSplitDropPosition({ ...pane, x: 200, y: 290 })).toBe("bottom");
  });

  it("prefers a side edge over top or bottom in a corner", () => {
    expect(resolveSplitDropPosition({ ...pane, x: 5, y: 5 })).toBe("left");
    expect(resolveSplitDropPosition({ ...pane, x: 395, y: 295 })).toBe("right");
  });

  it("picks the nearest edge in the band between the edges and the centre", () => {
    expect(resolveSplitDropPosition({ ...pane, x: 80, y: 150 })).toBe("left");
    expect(resolveSplitDropPosition({ ...pane, x: 320, y: 150 })).toBe("right");
    expect(resolveSplitDropPosition({ ...pane, x: 200, y: 60 })).toBe("top");
    expect(resolveSplitDropPosition({ ...pane, x: 200, y: 240 })).toBe("bottom");
  });
});
