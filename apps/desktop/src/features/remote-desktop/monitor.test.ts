import { expect, it } from "vitest";
import { displayForCapture, displayForSource, type CaptureFrame } from "./monitor";

const left = { id: 17, bounds: { x: -1200, y: 0, width: 1200, height: 800 }, scaleFactor: 2 };
const right = { id: 42, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
const displays = [right, left];
const source = { id: "screen:17:0", display_id: "" };
const frame: CaptureFrame = {
  displaySurface: "monitor",
  resizeMode: "none",
  width: 2400,
  height: 1600,
  frameWidth: 2400,
  frameHeight: 1600,
};

it("uses the explicit display ID, or the native macOS display ID only on macOS", () => {
  expect(displayForSource({ ...source, display_id: "42" }, 2, displays, "darwin")).toBe(right);
  expect(displayForSource(source, 2, displays, "darwin")).toBe(left);
  expect(displayForSource(source, 2, displays, "linux")).toBe("needs-frame");
  expect(displayForSource({ ...source, display_id: "3" }, 1, [left], "linux")).toBeUndefined();
  expect(displayForSource(source, 2, [left, { ...right, id: left.id }], "darwin")).toBeUndefined();
  expect(
    displayForSource({ ...source, display_id: "-10" }, 1, [{ id: -10 }], "linux"),
  ).toBeUndefined();
});

it("requires a consistent single-display inventory for the single-display shortcut", () => {
  expect(displayForSource(source, 1, [right], "linux")).toBe(right);
  expect(displayForSource(source, 2, [right], "linux")).toBeUndefined();
  expect(displayForSource({ ...source, id: "screen:-1:0" }, 1, displays, "linux")).toBeUndefined();
});

it("matches a portal-selected, negative-origin monitor by its actual full-resolution frame", () => {
  expect(displayForSource(source, 1, displays, "linux")).toBe("needs-frame");
  expect(displayForCapture(displays, frame)).toBe(left);
});

it.each([
  undefined,
  { ...frame, displaySurface: "window" },
  { ...frame, resizeMode: "crop-and-scale" },
  { ...frame, resizeMode: undefined },
  { ...frame, frameWidth: 1200 },
  { ...frame, height: NaN },
  { ...frame, width: 1200, height: 800, frameWidth: 1200, frameHeight: 800 },
])("refuses missing, resized, inconsistent and non-monitor frames", (invalid) => {
  expect(displayForCapture(displays, invalid)).toBeUndefined();
});

it.each([
  { ...right, bounds: { ...right.bounds, width: 2400, height: 1600 } },
  { ...right, bounds: { ...right.bounds, width: 3000, height: 2000 } },
  { ...right, bounds: { ...right.bounds, width: 1501, height: 1000 } },
  { ...right, bounds: { ...right.bounds, x: -1200 } },
  { ...right, id: -10 },
])("refuses displays indistinguishable after scaling, mirroring or unification", (other) => {
  expect(displayForCapture([left, other], frame)).toBeUndefined();
});
