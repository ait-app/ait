import { describe, expect, it, vi } from "vitest";
// Mobile builds resolve `./native-account` to the `.native.ts` file; this is the fallback
// every other platform gets.
const nativeAccountPath = "./native-account.ts";
const {
  getNativeAccount,
  getNativeHubLink,
  registerNativeAccountTransport,
  subscribeNativeAccount,
} = (await import(/* @vite-ignore */ nativeAccountPath)) as typeof import("./native-account");

describe("native account on platforms without secure credential storage", () => {
  it("offers no hub link", () => {
    expect(getNativeHubLink()).toBeNull();
  });

  it("explains where account login is available", async () => {
    await expect(getNativeAccount()).rejects.toThrow(
      "Account login is available in the native mobile and desktop apps.",
    );
  });

  it("refuses to register an account relay transport", () => {
    expect(() => registerNativeAccountTransport(() => {})).toThrow(
      "Native account relay is unavailable on this platform.",
    );
  });

  it("accepts subscribers but never notifies them", () => {
    const listener = vi.fn();

    const unsubscribe = subscribeNativeAccount(listener);

    expect(() => unsubscribe()).not.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });
});
