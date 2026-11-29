// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HOST_COLORS, type HostBadgeModel } from "@/hosts/appearance";
import { identityForeground } from "@/styles/identity-colors";
import { HostBadge, HOST_BADGE_ICON_SIZE } from "./host-badge";

vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  Server: ({ color, size }: { color?: string; size?: number }) => (
    <span data-testid="glyph" data-color={color} data-size={size} />
  ),
}));

function badge(patch: Partial<HostBadgeModel> = {}): HostBadgeModel {
  return { serverId: "srv-1", label: "Build box", color: "none", showLabel: true, ...patch };
}

/** Normalises a colour the way the DOM reports it back from an inline style. */
function cssColor(value: string): string {
  const probe = document.createElement("span");
  probe.style.color = value;
  return probe.style.color;
}

afterEach(cleanup);

describe("HostBadge", () => {
  it("names the host next to a server glyph", () => {
    const { getByTestId, getByText } = render(<HostBadge badge={badge()} />);

    expect(getByTestId("host-badge-srv-1").getAttribute("aria-label")).toBe("Build box");
    expect(getByText("Build box")).toBeTruthy();
    expect(getByTestId("glyph").dataset.size).toBe(String(HOST_BADGE_ICON_SIZE));
  });

  it("keeps the glyph and the accessible name when the label is hidden", () => {
    const { getByTestId, queryByText } = render(<HostBadge badge={badge({ showLabel: false })} />);

    expect(queryByText("Build box")).toBeNull();
    expect(getByTestId("glyph")).toBeTruthy();
    expect(getByTestId("host-badge-srv-1").getAttribute("aria-label")).toBe("Build box");
  });

  it("draws an uncoloured host in the muted foreground", () => {
    const { getByTestId, getByText } = render(<HostBadge badge={badge()} />);
    const muted = getByText("Build box").style.color;

    expect(muted).not.toBe("");
    expect(cssColor(getByTestId("glyph").dataset.color!)).toBe(muted);
  });

  it.each(HOST_COLORS.filter((color) => color !== "none"))(
    "draws glyph and label in the %s identity colour",
    (color) => {
      const { getByTestId, getByText } = render(<HostBadge badge={badge({ color })} />);
      // The fixture theme is light.
      const expected = cssColor(identityForeground(color as never, "light"));

      expect(cssColor(getByTestId("glyph").dataset.color!)).toBe(expected);
      expect(getByText("Build box").style.color).toBe(expected);
    },
  );
});
