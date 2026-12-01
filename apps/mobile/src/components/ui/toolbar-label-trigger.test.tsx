// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isToolbarLabelTriggerHighlighted,
  ToolbarLabelSelectTrigger,
} from "./toolbar-label-trigger";

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ToolbarLabelSelectTrigger", () => {
  it("shows its label and reports presses", () => {
    const onPress = vi.fn();
    render(<ToolbarLabelSelectTrigger label="main" onPress={onPress} testID="branch" />);

    fireEvent.click(screen.getByTestId("branch"));

    expect(screen.getByText("main")).toBeTruthy();
    expect(onPress).toHaveBeenCalledOnce();
  });

  it("highlights its label while its menu is open", () => {
    const { rerender } = render(<ToolbarLabelSelectTrigger label="main" testID="branch" />);
    const closedColor = screen.getByText("main").style.color;
    const closedBackground = screen.getByTestId("branch").style.backgroundColor;

    rerender(<ToolbarLabelSelectTrigger label="main" open testID="branch" />);

    expect(screen.getByText("main").style.color).not.toBe(closedColor);
    expect(screen.getByTestId("branch").style.backgroundColor).not.toBe(closedBackground);
  });
});

describe("isToolbarLabelTriggerHighlighted", () => {
  it("is on while hovered, pressed or open, and off otherwise", () => {
    expect(isToolbarLabelTriggerHighlighted({ pressed: false })).toBe(false);
    expect(isToolbarLabelTriggerHighlighted({ pressed: true })).toBe(true);
    expect(isToolbarLabelTriggerHighlighted({ pressed: false, hovered: true })).toBe(true);
    expect(isToolbarLabelTriggerHighlighted({ pressed: false, open: true })).toBe(true);
  });
});
