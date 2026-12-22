import { parseHexColor } from "@/utils/color";
import type { Theme } from "@/styles/theme";
import type { PrState } from "@/git/pr-status";

export function luminance([r, g, b]: number[]) {
  const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

// A text token may be too light behind a white glyph. Keep its hue and
// reduce the lightness only when the theme does not already have enough contrast.
export function solidBackground(color: string) {
  const rgb = parseHexColor(color);
  if (!rgb) return color;
  for (let percent = 100; percent >= 0; percent -= 5) {
    const channels = rgb.map((n) => Math.round((n * percent * 255) / 100));
    if (1.05 / (luminance(channels.map((n) => n / 255)) + 0.05) >= 4.5)
      return percent === 100
        ? color
        : "#" + channels.map((n) => n.toString(16).padStart(2, "0")).join("");
  }
  return color;
}
export function badgeColor(colors: Theme["colors"], state: PrState) {
  return solidBackground(
    {
      open: colors.accent,
      draft: colors.foregroundExtraMuted,
      closed: colors.statusDanger,
      merged: colors.statusMerged,
    }[state],
  );
}
