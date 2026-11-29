/** @vitest-environment jsdom */
import "@/i18n/i18next";
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TreeRailToggle } from "./tree-rail-toggle";
import { TreeChevron, treeRowPaddingLeft } from "./tree-primitives";

afterEach(cleanup);

it("offers to show the folder tree while it is hidden and toggles on press", () => {
  const onToggle = vi.fn();
  render(<TreeRailToggle visible={false} testID="toggle-tree" onToggle={onToggle} />);
  const button = screen.getByTestId("toggle-tree");
  expect(button.getAttribute("aria-label")).toBe("Show folder tree");
  expect(button.getAttribute("aria-selected")).toBe("false");
  fireEvent.click(button);
  expect(onToggle).toHaveBeenCalledTimes(1);
});

it("offers to hide the folder tree while it is visible", () => {
  render(<TreeRailToggle visible testID="toggle-tree" onToggle={vi.fn()} />);
  const button = screen.getByTestId("toggle-tree");
  expect(button.getAttribute("aria-label")).toBe("Hide folder tree");
  expect(button.getAttribute("aria-selected")).toBe("true");
});

it("points the tree chevron down only when the row is expanded", () => {
  const collapsed = render(<TreeChevron expanded={false} />);
  expect((collapsed.container.firstElementChild as HTMLElement).style.transform).toBe("");
  collapsed.unmount();
  const expanded = render(<TreeChevron expanded />);
  expect((expanded.container.firstElementChild as HTMLElement).style.transform).toBe(
    "rotate(90deg)",
  );
});

it("indents tree rows by a fixed step per level", () => {
  expect(treeRowPaddingLeft(1) - treeRowPaddingLeft(0)).toBe(12);
  expect(treeRowPaddingLeft(3) - treeRowPaddingLeft(0)).toBe(36);
});
