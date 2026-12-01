// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FloatingSurface } from "./floating";

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FloatingSurface", () => {
  it("keeps its own style when it has no frame to place", () => {
    render(<FloatingSurface testID="surface" style={{ opacity: 0.5 }} />);

    expect(screen.getByTestId("surface").style.opacity).toBe("0.5");
  });

  it("places itself by its frame, ignoring style-engine bookkeeping keys", () => {
    render(
      <FloatingSurface
        testID="surface"
        style={[{ opacity: 0.5 }]}
        frameStyle={{ position: "absolute", top: 12, unistyles_abc: "x" } as never}
      />,
    );
    const surface = screen.getByTestId("surface");

    expect(surface.style.top).toBe("12px");
    expect(surface.style.opacity).toBe("0.5");
    expect(surface.getAttribute("style")).not.toContain("unistyles");
  });
});
