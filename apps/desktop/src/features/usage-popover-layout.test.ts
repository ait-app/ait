import { expect, it } from "vitest";
import { usagePopoverBounds } from "./usage-popover-layout.js";

const anchor = { x: 1200, y: 0, width: 100, height: 24 };
const area = { x: 0, y: 24, width: 1440, height: 876 };

it("grows and shrinks to the content instead of retaining empty space", () => {
  expect(usagePopoverBounds(anchor, area, 310.2).height).toBe(311);
  expect(usagePopoverBounds(anchor, area, 180).height).toBe(180);
});

it("caps long lists below the menu bar and inside the work area", () => {
  const bounds = usagePopoverBounds(anchor, area, 4000);
  expect(bounds).toEqual({ x: 910, y: 29, width: 390, height: 863 });
  expect(bounds.y + bounds.height).toBeLessThan(area.y + area.height);
});

it("fits narrow displays and menu items near the left edge", () => {
  const bounds = usagePopoverBounds(
    { x: -600, y: 0, width: 80, height: 24 },
    { x: -600, y: 24, width: 300, height: 500 },
    200,
  );
  expect(bounds).toEqual({ x: -600, y: 29, width: 300, height: 200 });
});
