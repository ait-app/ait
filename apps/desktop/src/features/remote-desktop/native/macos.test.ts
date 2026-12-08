import { beforeEach, expect, it, vi } from "vitest";
import { openMacInput } from "./macos";

const quartz = vi.hoisted(() => ({
  CGEventSourceCreate: vi.fn(() => 1n),
  CGEventCreateMouseEvent: vi.fn(() => 2n),
  CGEventCreateKeyboardEvent: vi.fn(() => 3n),
  CGEventCreateScrollWheelEvent2: vi.fn(() => 4n),
  CGEventSetType: vi.fn(),
  CGEventSetIntegerValueField: vi.fn(),
  CGEventGetFlags: vi.fn(() => 0n),
  CGEventSetFlags: vi.fn(),
  CGEventPost: vi.fn(),
  CFRelease: vi.fn(),
}));
const trusted = vi.hoisted(() => vi.fn(() => true));
vi.mock("electron", () => ({ systemPreferences: { isTrustedAccessibilityClient: trusted } }));
vi.mock("koffi", () => ({
  default: {
    struct: () => ({}),
    load: () => ({
      func: (prototype: string) =>
        quartz[(prototype.match(/\w+(?=\()/)?.[0] ?? prototype) as keyof typeof quartz],
    }),
  },
}));

const area = { x: -80, y: 10, width: 80, height: 120 };
beforeEach(() => vi.clearAllMocks());

it("requires local Accessibility permission before creating a Quartz event source", () => {
  trusted.mockReturnValueOnce(false);
  expect(() => openMacInput(area)).toThrow(/Accessibility/);
  expect(trusted).toHaveBeenCalledWith(true);
  expect(quartz.CGEventSourceCreate).not.toHaveBeenCalled();
});

it("uses captured display coordinates, middle-button dragging, click count and pixel scrolling", () => {
  const input = openMacInput(area);
  input.move(30, 5);
  input.button(1, true);
  input.button(1, false);
  input.button(1, true);
  expect(quartz.CGEventSetIntegerValueField).toHaveBeenLastCalledWith(2n, 1, 2);
  input.move(35, 9);
  expect(quartz.CGEventCreateMouseEvent).toHaveBeenLastCalledWith(1n, 27, { x: -45, y: 19 }, 2);
  input.wheel(12, -18);
  expect(quartz.CGEventCreateScrollWheelEvent2).toHaveBeenCalledWith(1n, 0, 2, 18, -12, 0);
  input.button(1, false);
  input.close();
  input.close();
  expect(quartz.CFRelease.mock.calls.filter(([handle]) => handle === 1n)).toHaveLength(1);
  const posted = quartz.CGEventPost.mock.calls.length;
  input.move(1, 1);
  expect(quartz.CGEventPost).toHaveBeenCalledTimes(posted);
});

it("uses physical keycodes and keeps Shift set until both sides have been released", () => {
  const input = openMacInput(area);
  input.key("ShiftLeft", true);
  input.key("ShiftRight", true);
  input.key("ShiftLeft", false);
  expect(quartz.CGEventSetType).toHaveBeenCalledWith(3n, 12);
  input.key("KeyA", true);
  expect(quartz.CGEventCreateKeyboardEvent).toHaveBeenLastCalledWith(1n, 0, true);
  expect(quartz.CGEventSetFlags).toHaveBeenLastCalledWith(3n, 1n << 17n);
  input.key("ShiftRight", false);
  expect(quartz.CGEventSetFlags).toHaveBeenLastCalledWith(3n, 0n);
  input.close();
});
