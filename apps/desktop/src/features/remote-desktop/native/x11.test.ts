import { beforeEach, expect, it, vi } from "vitest";
import { openX11Input } from "./x11";

const xcb = vi.hoisted(() => ({
  xcb_connect: vi.fn(() => 1n),
  xcb_disconnect: vi.fn(),
  xcb_connection_has_error: vi.fn(() => 0),
  xcb_get_setup: vi.fn(() => 2n),
  xcb_setup_roots_iterator: vi.fn(() => ({ data: 3n, rem: 1, index: 0 })),
  xcb_screen_next: vi.fn(),
  xcb_test_get_version: vi.fn(() => ({ sequence: 5 })),
  xcb_test_get_version_reply: vi.fn<() => bigint | null>(() => 6n),
  xcb_test_fake_input_checked: vi.fn(() => ({ sequence: 7 })),
  xcb_request_check: vi.fn<() => bigint | null>(() => null),
  free: vi.fn(),
}));
vi.mock("koffi", () => ({
  default: {
    struct: () => ({}),
    pointer: () => ({}),
    inout: () => ({}),
    decode: () => 42,
    load: () => ({
      func: (prototype: string) =>
        xcb[(prototype.match(/\w+(?=\()/)?.[0] ?? prototype) as keyof typeof xcb],
    }),
  },
}));

const area = { x: 900, y: -60, width: 200, height: 100 };
beforeEach(() => vi.clearAllMocks());

it("requires XTEST and closes the private display connection when opening fails", () => {
  xcb.xcb_test_get_version_reply.mockReturnValueOnce(null);
  expect(() => openX11Input(area)).toThrow(/XTEST/);
  expect(xcb.xcb_disconnect).toHaveBeenCalledWith(1n);
});

it("addresses the captured X11 root, uses physical keycodes, and accumulates wheel steps", () => {
  const input = openX11Input(area);
  input.move(18.6, 3.2);
  expect(xcb.xcb_test_fake_input_checked).toHaveBeenLastCalledWith(1n, 6, 0, 0, 42, 919, -57, 0);
  input.key("KeyA", true);
  expect(xcb.xcb_test_fake_input_checked).toHaveBeenLastCalledWith(1n, 2, 38, 0, 42, 0, 0, 0);
  input.key("KeyA", false);
  input.button(2, true);
  expect(xcb.xcb_test_fake_input_checked).toHaveBeenLastCalledWith(1n, 4, 3, 0, 42, 0, 0, 0);
  input.button(2, false);
  xcb.xcb_test_fake_input_checked.mockClear();
  input.wheel(-15, 30);
  expect(xcb.xcb_test_fake_input_checked).not.toHaveBeenCalled();
  input.wheel(-25, 10);
  expect(xcb.xcb_test_fake_input_checked.mock.calls.map((call) => call.slice(1, 3))).toEqual([
    [4, 5],
    [5, 5],
    [4, 6],
    [5, 6],
  ]);
  input.close();
  input.close();
  expect(xcb.xcb_disconnect).toHaveBeenCalledTimes(1);
});

it("rejects coordinates outside the signed X11 range and propagates server errors", () => {
  const input = openX11Input({ ...area, x: 32760 });
  expect(() => input.move(10, 0)).toThrow(/coordinate range/);
  expect(xcb.xcb_test_fake_input_checked).not.toHaveBeenCalled();
  xcb.xcb_request_check.mockReturnValueOnce(8n);
  expect(() => input.key("Enter", true)).toThrow(/XTEST/);
  expect(xcb.free).toHaveBeenCalledWith(8n);
  input.close();
});
