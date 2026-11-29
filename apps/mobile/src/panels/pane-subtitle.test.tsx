/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaneSubtitle } from "./pane-subtitle";

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PaneSubtitle", () => {
  it("shows the facts line under the given test id", () => {
    render(<PaneSubtitle text="Sonnet · High · 12k / 200k tokens (6%)" testID="facts" />);

    expect(screen.getByTestId("facts").textContent).toBe("Sonnet · High · 12k / 200k tokens (6%)");
  });

  it("renders without a test id", () => {
    const view = render(<PaneSubtitle text="Observing" />);

    expect(view.container.textContent).toBe("Observing");
    expect(view.container.querySelector("[data-testid]")).toBeNull();
  });
});
