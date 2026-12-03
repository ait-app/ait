import { beforeEach, expect, it, vi } from "vitest";
import { isMacConsoleSession } from "./mac-session";

const session = vi.hoisted(() => ({
  kCGSSessionOnConsoleKey: true,
  kCGSessionLoginDoneKey: true,
  kCGSSessionUserIDKey: 501,
}));
const native = vi.hoisted(() => ({
  CGSessionCopyCurrentDictionary: vi.fn((): typeof session | null => session),
  CFStringCreateWithCString: vi.fn((_allocator: null, key: string) => key),
  CFDictionaryGetValue: vi.fn(
    (dict: typeof session, key: keyof typeof session): unknown => dict[key],
  ),
  CFGetTypeID: vi.fn((value: unknown) => typeof value),
  CFBooleanGetTypeID: vi.fn(() => "boolean"),
  CFBooleanGetValue: vi.fn(Number),
  CFNumberGetTypeID: vi.fn(() => "number"),
  CFNumberGetValue: vi.fn((value: number, _type: number, out: BigInt64Array) => {
    out[0] = BigInt(value);
    return 1;
  }),
  CFRelease: vi.fn(),
}));
vi.mock("node:os", () => ({ userInfo: () => ({ uid: 501 }) }));
vi.mock("koffi", () => ({
  default: {
    load: () => ({
      func: (prototype: string) => native[prototype.match(/\w+(?=\()/)![0] as keyof typeof native],
    }),
  },
}));

beforeEach(() => vi.clearAllMocks());

it("requires a completed foreground console login belonging to the current user", () => {
  expect(isMacConsoleSession()).toBe(true);
  expect(native.CFRelease.mock.calls.map(([value]) => value)).toEqual([
    "kCGSSessionOnConsoleKey",
    "kCGSessionLoginDoneKey",
    "kCGSSessionUserIDKey",
    session,
  ]);
  for (const change of [
    { kCGSSessionOnConsoleKey: false },
    { kCGSessionLoginDoneKey: false },
    { kCGSSessionUserIDKey: 502 },
  ]) {
    native.CGSessionCopyCurrentDictionary.mockReturnValueOnce({ ...session, ...change });
    expect(isMacConsoleSession()).toBe(false);
  }
});

it("rejects a missing session, missing or mistyped flags, and unreadable user IDs", () => {
  native.CGSessionCopyCurrentDictionary.mockReturnValueOnce(null);
  expect(isMacConsoleSession()).toBe(false);
  expect(native.CFRelease).not.toHaveBeenCalled();
  for (const flag of [null, 1, "true"]) {
    native.CFDictionaryGetValue.mockReturnValueOnce(flag);
    expect(isMacConsoleSession()).toBe(false);
    expect(native.CFRelease).toHaveBeenLastCalledWith(session);
  }
  native.CFNumberGetValue.mockReturnValueOnce(0);
  expect(isMacConsoleSession()).toBe(false);
  expect(native.CFRelease).toHaveBeenLastCalledWith(session);
});

it("releases both owned objects if the native lookup fails", () => {
  native.CFDictionaryGetValue.mockImplementationOnce(() => {
    throw new Error("Unavailable");
  });
  expect(isMacConsoleSession()).toBe(false);
  expect(native.CFRelease.mock.calls).toEqual([["kCGSSessionOnConsoleKey"], [session]]);
});
