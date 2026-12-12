import { describe, expect, it } from "vitest";
import { resolveStatusBarBottomPadding, resolveStatusBarMetrics } from "./metrics";

describe("resolveStatusBarBottomPadding", () => {
  it.each([
    [0, 0],
    [10, 7],
    [24, 16],
    [34, 26],
    [48, 40],
  ])("shares touch row spacing with a %i dp bottom inset", (inset, padding) => {
    expect(resolveStatusBarBottomPadding(true, inset)).toBe(padding);
    expect(resolveStatusBarBottomPadding(false, inset)).toBe(inset);
  });
});

describe("resolveStatusBarMetrics", () => {
  it("is a 28px row plus its 1px top border under a fine pointer", () => {
    expect(resolveStatusBarMetrics(false)).toEqual({ coarse: false, rowHeight: 28, height: 29 });
  });

  it("grows to a 36px row under a touch pointer", () => {
    expect(resolveStatusBarMetrics(true)).toEqual({ coarse: true, rowHeight: 36, height: 37 });
  });
});
