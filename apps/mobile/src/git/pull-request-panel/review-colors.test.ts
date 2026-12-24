import { expect, it } from "vitest";
import { parseHexColor } from "@/utils/color";
import { luminance, solidBackground } from "./review-colors";

it.each(["#20744A", "#d8847b", "#717574", "#a890d5", "#a1a1aa", "#e4e4e7"])(
  "keeps white badge text readable on %s",
  (color) => {
    const background = solidBackground(color);
    expect(1.05 / (luminance(parseHexColor(background)!) + 0.05)).toBeGreaterThanOrEqual(4.5);
    if (color === "#20744A") expect(background).toBe(color);
  },
);

it("uses normalized color channels for light labels and pale status tokens", () => {
  expect(luminance(parseHexColor("#fff")!)).toBeCloseTo(1);
  expect(luminance(parseHexColor("#808080")!)).toBeCloseTo(0.21586);
  expect(solidBackground("#d8847b")).not.toBe("#d8847b");
});
