// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WORKSPACE_LABEL_COLORS } from "@ait/protocol/workspace-labels";
import { identityForeground, identityTint } from "@/styles/identity-colors";
import { WorkspaceLabelChip } from "./chip";
import { getLabelCommandCenterIcon } from "./command-center-icon";
import { WorkspaceLabelDot } from "./swatch";

vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));

/** jsdom normalises every colour to `rgb()`/`rgba()`, so compare after the same round trip. */
function cssColor(value: string): string {
  const probe = document.createElement("span");
  probe.style.color = value;
  return probe.style.color;
}

/** Channels of an `rgb()`/`rgba()` string; react-native-web rounds alpha, so it is compared apart. */
function channels(value: string): { rgb: number[]; alpha: number } {
  const [red, green, blue, alpha = 1] = (value.match(/[\d.]+/g) ?? []).map(Number);
  return { rgb: [red, green, blue] as number[], alpha };
}

afterEach(() => {
  cleanup();
});

describe("WorkspaceLabelChip", () => {
  it.each(WORKSPACE_LABEL_COLORS)(
    "writes a %s label's name in its identity colour on a tint of the same hue",
    (color) => {
      render(<WorkspaceLabelChip label={{ name: "Needs review", color }} />);

      const chip = screen.getByTestId("workspace-label-chip-Needs review");
      const name = screen.getByText("Needs review");
      expect(chip.contains(name)).toBe(true);
      const ground = channels(chip.style.backgroundColor);
      expect(ground.rgb).toEqual(channels(cssColor(identityTint(color))).rgb);
      expect(ground.alpha).toBeCloseTo(0.1, 2);
      expect(name.style.color).toBe(cssColor(identityForeground(color, "light")));
    },
  );
});

describe("getLabelCommandCenterIcon", () => {
  it("returns one stable icon per colour that draws that colour's dot", () => {
    const Red = getLabelCommandCenterIcon("red");
    expect(getLabelCommandCenterIcon("red") === Red).toBe(true);
    expect(getLabelCommandCenterIcon("sky") === Red).toBe(false);

    const icon = render(<Red size={16} />);
    const dot = render(<WorkspaceLabelDot color="red" />);
    const iconDot = icon.container.firstElementChild as HTMLElement;
    const plainDot = dot.container.firstElementChild as HTMLElement;
    expect(iconDot.style.backgroundColor).toBe(cssColor(identityForeground("red", "light")));
    expect(iconDot.getAttribute("style")).toBe(plainDot.getAttribute("style"));
  });
});
