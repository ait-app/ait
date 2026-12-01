import { beforeEach, describe, expect, it, vi } from "vitest";
import { openExternalUrl, openSmsUrl } from "./open-external-url";

const openUrl = vi.hoisted(() => vi.fn(async (_url: string) => {}));
const linkingOpenUrl = vi.hoisted(() => vi.fn(async (_url: string) => {}));
vi.mock("expo-linking", () => ({ openURL: linkingOpenUrl }));
const env = vi.hoisted(() => ({ web: true, desktop: true }));
vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return env.web;
  },
}));
vi.mock("@/desktop/host", () => ({
  getDesktopHost: () => (env.desktop ? { opener: { openUrl } } : null),
}));

beforeEach(() => {
  env.web = true;
  env.desktop = true;
  openUrl.mockClear();
  linkingOpenUrl.mockClear();
});

describe("SMS links", () => {
  it("opens an sms link in the system handler", async () => {
    await openSmsUrl("sms:+14155550100&body=ait-abcd");
    expect(linkingOpenUrl).toHaveBeenCalledWith("sms:+14155550100&body=ait-abcd");
  });

  it.each(["https://example.test", "tel:+14155550100", "javascript:alert(1)", "invalid"])(
    "ignores %s",
    async (url) => {
      await expect(openSmsUrl(url)).resolves.toBeUndefined();
      expect(linkingOpenUrl).not.toHaveBeenCalled();
    },
  );
});

describe("external URLs", () => {
  it("opens the email contact through the desktop host", async () => {
    await openExternalUrl("mailto:dong@necoex.com");
    expect(openUrl).toHaveBeenCalledWith("mailto:dong@necoex.com");
  });

  it.each([
    "file:///private/data",
    "javascript:alert(1)",
    "sms:+14155550100",
    "/relative",
    "invalid",
  ])("safely ignores %s for fire-and-forget callers", async (url) => {
    await expect(openExternalUrl(url)).resolves.toBeUndefined();
    expect(openUrl).not.toHaveBeenCalled();
  });
});

describe("external URLs outside the desktop app", () => {
  it("opens a new browser tab on the web without the desktop host", async () => {
    env.desktop = false;
    const open = vi.fn();
    vi.stubGlobal("window", { open });
    try {
      await openExternalUrl("https://example.test/docs");
      expect(open).toHaveBeenCalledWith(
        "https://example.test/docs",
        "_blank",
        "noopener,noreferrer",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("hands the URL to the system on native platforms", async () => {
    env.web = false;
    await openExternalUrl("https://example.test/docs");
    expect(linkingOpenUrl).toHaveBeenCalledWith("https://example.test/docs");
    expect(openUrl).not.toHaveBeenCalled();
  });
});
