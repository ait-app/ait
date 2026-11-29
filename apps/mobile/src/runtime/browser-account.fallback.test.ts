import { describe, expect, it, vi } from "vitest";
// The test resolver prefers `.web.ts`; name the native fallback explicitly.
const browserAccountPath = "./browser-account.ts";
const {
  getBrowserAccount,
  getBrowserHubLink,
  registerBrowserAccountTransport,
  subscribeBrowserAccount,
  supportsBrowserAccount,
} = (await import(/* @vite-ignore */ browserAccountPath)) as typeof import("./browser-account");

describe("browser account on platforms without one", () => {
  it("reports that browser accounts are unsupported and offers no hub link", () => {
    expect(supportsBrowserAccount()).toBe(false);
    expect(getBrowserHubLink()).toBeNull();
  });

  it("rejects attempts to use a browser account session", async () => {
    await expect(getBrowserAccount()).rejects.toThrow(
      "Browser account sessions are unavailable on this platform.",
    );
    expect(() => registerBrowserAccountTransport(() => {})).toThrow(
      "Browser account sessions are unavailable on this platform.",
    );
  });

  it("accepts subscribers but never notifies them", () => {
    const listener = vi.fn();

    const unsubscribe = subscribeBrowserAccount(listener);

    expect(() => unsubscribe()).not.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });
});
