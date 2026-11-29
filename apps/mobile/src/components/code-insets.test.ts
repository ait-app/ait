import { describe, expect, it } from "vitest";
import { getCodeInsets, lineNumberGutterWidth } from "@/components/code-insets";
import { darkTheme, type Theme } from "@/styles/theme";

function themeWithSpacing(spacing: Record<number, number | undefined>): Theme {
  return { ...darkTheme, spacing } as unknown as Theme;
}

describe("line number gutter width", () => {
  it.each([
    [1, 12, 28],
    [99, 12, 28],
    [100, 12, 36],
    [12_345, 12, 52],
    [100, 13, 39],
  ])("fits line %d at font size %d in %dpx", (maxLineNumber, fontSize, width) => {
    expect(lineNumberGutterWidth(maxLineNumber, fontSize)).toBe(width);
  });
});

describe("code insets", () => {
  it("pads code by the theme's third spacing step, with room for the scrollbars", () => {
    expect(getCodeInsets(darkTheme)).toEqual({
      padding: darkTheme.spacing[3],
      extraRight: darkTheme.spacing[4],
      extraBottom: darkTheme.spacing[3],
    });
  });

  it("falls back to the fourth step, then to 12px, in a theme that lacks the step", () => {
    expect(getCodeInsets(themeWithSpacing({ 4: 20 })).padding).toBe(20);
    expect(getCodeInsets(themeWithSpacing({})).padding).toBe(12);
  });
});
