import { describe, expect, it } from "vitest";
import { resolveStatusBarMetrics } from "./metrics";

describe("resolveStatusBarMetrics", () => {
  it("is a 28px row plus its 1px top border under a fine pointer", () => {
    expect(resolveStatusBarMetrics(false)).toEqual({ coarse: false, rowHeight: 28, height: 29 });
  });

  it("grows to a 36px row under a touch pointer", () => {
    expect(resolveStatusBarMetrics(true)).toEqual({ coarse: true, rowHeight: 36, height: 37 });
  });
});
