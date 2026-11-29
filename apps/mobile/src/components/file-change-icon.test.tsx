/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { FileChangeIcon } from "@/components/file-change-icon";

interface IconProps {
  color?: string;
  accessibilityLabel?: string;
}

// The shared icon stub draws nothing; these keep the glyph, its colour and its label.
vi.mock("lucide-react-native", () => {
  const icon = (glyph: string) =>
    function Icon({ color, accessibilityLabel }: IconProps) {
      return <i data-glyph={glyph} data-color={color} aria-label={accessibilityLabel} />;
    };
  return {
    SquarePlus: icon("plus"),
    SquareMinus: icon("minus"),
    SquareDot: icon("dot"),
  };
});

afterEach(cleanup);

describe("file change icon", () => {
  it.each([
    ["added", "New", "plus", "#15803d"],
    ["deleted", "Deleted", "minus", "#b91c1c"],
    ["modified", "Modified", "dot", "#d97706"],
  ] as const)("marks an %s file", (change, label, glyph, colour) => {
    render(<FileChangeIcon change={change} />);
    const icon = screen.getByLabelText(label);
    expect(icon.dataset.glyph).toBe(glyph);
    expect(icon.dataset.color).toBe(colour);
  });
});
