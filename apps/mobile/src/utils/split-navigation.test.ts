import { describe, expect, it } from "vitest";
import type { SplitNode } from "@/stores/workspace-layout-store";
import { findAdjacentPane } from "./split-navigation";

function createPaneNode(id: string, hidden = false): SplitNode {
  return {
    kind: "pane",
    pane: {
      id,
      tabIds: [],
      focusedTabId: null,
      ...(hidden ? { hidden: true } : {}),
    },
  };
}

function createGroupNode(input: {
  direction: "horizontal" | "vertical";
  sizes: number[];
  children: SplitNode[];
}): SplitNode {
  return {
    kind: "group",
    group: {
      id: `${input.direction}-group`,
      direction: input.direction,
      sizes: input.sizes,
      children: input.children,
    },
  };
}

describe("findAdjacentPane", () => {
  it("finds direct horizontal and vertical neighbors in nested layouts", () => {
    const root = createGroupNode({
      direction: "horizontal",
      sizes: [0.25, 0.5, 0.25],
      children: [
        createPaneNode("left"),
        createGroupNode({
          direction: "vertical",
          sizes: [0.5, 0.5],
          children: [createPaneNode("top-middle"), createPaneNode("bottom-middle")],
        }),
        createPaneNode("right"),
      ],
    });

    expect(findAdjacentPane(root, "top-middle", "left")).toBe("left");
    expect(findAdjacentPane(root, "top-middle", "right")).toBe("right");
    expect(findAdjacentPane(root, "top-middle", "down")).toBe("bottom-middle");
    expect(findAdjacentPane(root, "bottom-middle", "up")).toBe("top-middle");
  });

  it("returns null when there is no pane in the requested direction", () => {
    const root = createGroupNode({
      direction: "horizontal",
      sizes: [0.5, 0.5],
      children: [createPaneNode("left"), createPaneNode("right")],
    });

    expect(findAdjacentPane(root, "left", "left")).toBeNull();
    expect(findAdjacentPane(root, "right", "right")).toBeNull();
    expect(findAdjacentPane(root, "left", "up")).toBeNull();
  });

  it("prefers the closest overlapping pane when multiple candidates exist", () => {
    const root = createGroupNode({
      direction: "vertical",
      sizes: [0.5, 0.5],
      children: [
        createPaneNode("top"),
        createGroupNode({
          direction: "horizontal",
          sizes: [0.5, 0.5],
          children: [createPaneNode("bottom-left"), createPaneNode("bottom-right")],
        }),
      ],
    });

    expect(findAdjacentPane(root, "top", "down")).toBe("bottom-left");
    expect(findAdjacentPane(root, "bottom-right", "up")).toBe("top");
  });

  it("skips hidden panes", () => {
    const root = createGroupNode({
      direction: "horizontal",
      sizes: [0.3, 0.3, 0.4],
      children: [createPaneNode("left"), createPaneNode("hidden", true), createPaneNode("right")],
    });

    expect(findAdjacentPane(root, "left", "right")).toBe("right");
    expect(findAdjacentPane(root, "hidden", "right")).toBeNull();
  });
});

describe("findAdjacentPane tie-breaking", () => {
  const column = (sizes: number[], ids: string[]) =>
    createGroupNode({
      direction: "vertical",
      sizes,
      children: ids.map((pane) => createPaneNode(pane)),
    });

  it("prefers the nearest pane in the requested direction", () => {
    const root = createGroupNode({
      direction: "horizontal",
      sizes: [0.25, 0.25, 0.5],
      children: [createPaneNode("far"), createPaneNode("near"), createPaneNode("focused")],
    });
    expect(findAdjacentPane(root, "focused", "left")).toBe("near");
  });

  it("prefers a pane that touches the focused pane over one beyond a gap", () => {
    const root = createGroupNode({
      direction: "horizontal",
      sizes: [0.5, 0.5],
      children: [
        column([0.5, 0.5], ["left-top", "left-bottom"]),
        column([0.25, 0.25, 0.5], ["right-1", "right-2", "right-3"]),
      ],
    });
    expect(findAdjacentPane(root, "right-1", "left")).toBe("left-top");
    expect(findAdjacentPane(root, "left-bottom", "right")).toBe("right-3");
  });

  it("prefers the larger overlap and then the closer center", () => {
    const root = createGroupNode({
      direction: "horizontal",
      sizes: [0.5, 0.5],
      children: [
        column([0.25, 0.25, 0.5], ["left-1", "left-2", "left-3"]),
        column([0.5, 0.5], ["right-top", "right-bottom"]),
      ],
    });
    // left-3 overlaps right-bottom fully; left-2 only touches it.
    expect(findAdjacentPane(root, "right-bottom", "left")).toBe("left-3");
    // left-1 and left-2 overlap right-top equally; ties resolve by center, then id.
    expect(findAdjacentPane(root, "right-top", "left")).toBe("left-1");
  });

  it("prefers the pane whose center is closer when overlaps are equal", () => {
    const root = createGroupNode({
      direction: "horizontal",
      sizes: [0.5, 0.5],
      children: [
        column([0.2, 0.2, 0.6], ["left-1", "left-2", "left-3"]),
        column([0.5, 0.5], ["right-top", "right-bottom"]),
      ],
    });
    expect(findAdjacentPane(root, "right-top", "left")).toBe("left-2");
  });

  it("measures the gap to panes that only sit diagonally", () => {
    const root = createGroupNode({
      direction: "vertical",
      sizes: [0.5, 0.5],
      children: [
        createGroupNode({
          direction: "horizontal",
          sizes: [0.5, 0.5],
          children: [createPaneNode("top-left"), createPaneNode("top-right")],
        }),
        createGroupNode({
          direction: "horizontal",
          sizes: [0.25, 0.25, 0.5],
          children: [
            createPaneNode("bottom-1"),
            createPaneNode("bottom-2"),
            createPaneNode("bottom-3"),
          ],
        }),
      ],
    });
    expect(findAdjacentPane(root, "bottom-3", "up")).toBe("top-right");
    expect(findAdjacentPane(root, "top-left", "down")).toBe("bottom-1");
    expect(findAdjacentPane(root, "top-right", "down")).toBe("bottom-3");
  });
});
