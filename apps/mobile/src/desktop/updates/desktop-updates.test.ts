import { afterEach, describe, expect, it, vi } from "vitest";
// Transform the module graph during collection, so the first test's fresh import is not charged
// for it against the test timeout.
import "./desktop-updates";

async function loadModuleForPlatform(platform: "web" | "ios" | "android") {
  vi.resetModules();
  vi.doMock("react-native", () => ({ Platform: { OS: platform } }));
  return import("./desktop-updates");
}

describe("desktop-updates helpers", () => {
  afterEach(() => {
    vi.doUnmock("react-native");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("normalizes versions for app-daemon comparisons", async () => {
    const { normalizeVersionForComparison } = await loadModuleForPlatform("web");

    expect(normalizeVersionForComparison(" v0.1.15 ")).toBe("0.1.15");
    expect(normalizeVersionForComparison("0.1.15")).toBe("0.1.15");
    expect(normalizeVersionForComparison(null)).toBeNull();
  });

  it("detects version mismatch after normalization", async () => {
    const { isVersionMismatch } = await loadModuleForPlatform("web");

    expect(isVersionMismatch("v0.1.15", "0.1.15")).toBe(false);
    expect(isVersionMismatch("0.1.15", "0.1.16")).toBe(true);
    expect(isVersionMismatch("0.1.15", null)).toBe(false);
  });

  it("formats display versions with v prefix and unavailable fallback", async () => {
    const { formatVersionWithPrefix } = await loadModuleForPlatform("web");

    expect(formatVersionWithPrefix("0.2.0")).toBe("v0.2.0");
    expect(formatVersionWithPrefix("v0.2.0")).toBe("v0.2.0");
    expect(formatVersionWithPrefix("2026-10-25-abcdef01")).toBe("2026-10-25-abcdef01");
    expect(formatVersionWithPrefix("git-2026-10-25-abcdef01")).toBe("git-2026-10-25-abcdef01");
    expect(formatVersionWithPrefix(null)).toBe("\u2014");
  });

  it("parses runtime info defensively", async () => {
    const { parseDesktopRuntimeInfo } = await loadModuleForPlatform("web");

    expect(
      parseDesktopRuntimeInfo({
        appVersion: " 0.1.64 ",
        runningUnderARM64Translation: true,
      }),
    ).toEqual({
      appVersion: "0.1.64",
      runningUnderARM64Translation: true,
    });
    expect(parseDesktopRuntimeInfo(null)).toEqual({
      appVersion: null,
      runningUnderARM64Translation: false,
    });
  });

  it("builds the direct Apple Silicon DMG URL from a version", async () => {
    const { buildMacAppleSiliconDownloadUrl } = await loadModuleForPlatform("web");

    expect(buildMacAppleSiliconDownloadUrl("v0.1.64")).toBe(
      "https://github.com/ait-app/ait/releases/download/v0.1.64/Ait-0.1.64-arm64.dmg",
    );
    expect(buildMacAppleSiliconDownloadUrl(null)).toBeNull();
  });

  function stubInvoke(result: unknown) {
    const invoke = vi.fn(async () => result);
    vi.stubGlobal("window", { paseoDesktop: { invoke } });
    return invoke;
  }

  it("shows the update section only inside the desktop app on web", async () => {
    vi.stubGlobal("window", { paseoDesktop: {} });
    expect((await loadModuleForPlatform("web")).shouldShowDesktopUpdateSection()).toBe(true);
    expect((await loadModuleForPlatform("ios")).shouldShowDesktopUpdateSection()).toBe(false);

    vi.stubGlobal("window", {});
    expect((await loadModuleForPlatform("web")).shouldShowDesktopUpdateSection()).toBe(false);
  });

  it("reads runtime info from the main process", async () => {
    const invoke = stubInvoke({ appVersion: "1.2.0", runningUnderARM64Translation: true });
    const { getDesktopRuntimeInfo } = await loadModuleForPlatform("web");

    await expect(getDesktopRuntimeInfo()).resolves.toEqual({
      appVersion: "1.2.0",
      runningUnderARM64Translation: true,
    });
    expect(invoke).toHaveBeenCalledWith("desktop_get_runtime_info", undefined);
  });

  it("checks for updates on the requested channel and normalizes the answer", async () => {
    const invoke = stubInvoke({
      hasUpdate: true,
      readyToInstall: "yes",
      currentVersion: " 1.2.0 ",
      latestVersion: "1.3.0",
      body: "   ",
      date: 20261120,
      errorMessage: null,
    });
    const { checkDesktopAppUpdate } = await loadModuleForPlatform("web");

    await expect(
      checkDesktopAppUpdate({ releaseChannel: "beta", intent: "manual" }),
    ).resolves.toEqual({
      hasUpdate: true,
      readyToInstall: false,
      currentVersion: "1.2.0",
      latestVersion: "1.3.0",
      body: null,
      date: null,
      errorMessage: null,
    });
    expect(invoke).toHaveBeenCalledWith("check_app_update", {
      releaseChannel: "beta",
      intent: "manual",
    });
  });

  it("installs an update and falls back to the standard installed message", async () => {
    const invoke = stubInvoke({ installed: true, version: "1.3.0" });
    const { installDesktopAppUpdate } = await loadModuleForPlatform("web");
    const { i18n } = await import("@/i18n/i18next");

    await expect(installDesktopAppUpdate({ releaseChannel: "stable" })).resolves.toEqual({
      installed: true,
      version: "1.3.0",
      message: i18n.t("desktop.updates.status.installed"),
    });
    expect(invoke).toHaveBeenCalledWith("install_app_update", { releaseChannel: "stable" });

    stubInvoke({ installed: false, message: "Download still in progress" });
    await expect(installDesktopAppUpdate({ releaseChannel: "stable" })).resolves.toEqual({
      installed: false,
      version: null,
      message: "Download still in progress",
    });
  });

  it("rejects update responses that are not objects", async () => {
    stubInvoke(null);
    const { checkDesktopAppUpdate, installDesktopAppUpdate } = await loadModuleForPlatform("web");

    await expect(
      checkDesktopAppUpdate({ releaseChannel: "stable", intent: "automatic" }),
    ).rejects.toThrow("Unexpected response while checking desktop updates.");
    await expect(installDesktopAppUpdate({ releaseChannel: "stable" })).rejects.toThrow(
      "Unexpected response while installing desktop update.",
    );
  });
});
