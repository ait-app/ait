/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildFakeCheckResult,
  buildFakeInstallResult,
} from "./test-utils/fake-desktop-app-updater-port";

const mocks = vi.hoisted(() => ({
  settings: { isLoading: true, releaseChannel: "stable" as "stable" | "beta" },
  isDesktopApp: true,
  reportError: vi.fn(),
  checkDesktopAppUpdate: vi.fn(),
  installDesktopAppUpdate: vi.fn(),
}));

vi.mock("@/desktop/updates/desktop-updates", () => ({
  checkDesktopAppUpdate: mocks.checkDesktopAppUpdate,
  installDesktopAppUpdate: mocks.installDesktopAppUpdate,
  shouldShowDesktopUpdateSection: () => mocks.isDesktopApp,
  formatVersionWithPrefix: (version: string | null | undefined) => version ?? "",
}));
vi.mock("@/desktop/settings/desktop-settings", () => ({
  useDesktopSettings: () => ({
    settings: { releaseChannel: mocks.settings.releaseChannel },
    isLoading: mocks.settings.isLoading,
  }),
}));
vi.mock("@/desktop/hooks/desktop-ipc-error", () => ({
  useDesktopIpcErrorReporter: () => mocks.reportError,
}));

// Transform the module graph during collection, so the first test's fresh import is not charged
// for it against the test timeout.
import "./use-desktop-app-updater";

async function loadHook() {
  vi.resetModules();
  return (await import("./use-desktop-app-updater")).useDesktopAppUpdater;
}

describe("useDesktopAppUpdater", () => {
  afterEach(cleanup);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.settings.isLoading = true;
    mocks.settings.releaseChannel = "stable";
    mocks.isDesktopApp = true;
    mocks.checkDesktopAppUpdate.mockResolvedValue(buildFakeCheckResult());
    mocks.installDesktopAppUpdate.mockResolvedValue(buildFakeInstallResult({ installed: true }));
  });

  it("waits for desktop settings before the automatic check", async () => {
    const useDesktopAppUpdater = await loadHook();
    const { rerender } = renderHook(() => useDesktopAppUpdater());
    expect(mocks.checkDesktopAppUpdate).not.toHaveBeenCalled();

    mocks.settings.isLoading = false;
    mocks.settings.releaseChannel = "beta";
    rerender();

    await waitFor(() => expect(mocks.checkDesktopAppUpdate).toHaveBeenCalledOnce());
    expect(mocks.checkDesktopAppUpdate).toHaveBeenCalledWith({
      releaseChannel: "beta",
      intent: "automatic",
    });
  });

  it("runs one automatic check for the sidebar and Settings together", async () => {
    mocks.settings.isLoading = false;
    const useDesktopAppUpdater = await loadHook();
    renderHook(() => useDesktopAppUpdater());
    renderHook(() => useDesktopAppUpdater());

    await waitFor(() => expect(mocks.checkDesktopAppUpdate).toHaveBeenCalled());
    await act(async () => {});
    expect(mocks.checkDesktopAppUpdate).toHaveBeenCalledOnce();
  });

  it("shares one updater between callers so a second install is ignored", async () => {
    mocks.settings.isLoading = false;
    let finishInstall: (value: unknown) => void = () => {};
    mocks.installDesktopAppUpdate.mockReturnValue(
      new Promise((resolve) => {
        finishInstall = resolve;
      }),
    );
    const useDesktopAppUpdater = await loadHook();
    const sidebar = renderHook(() => useDesktopAppUpdater());
    const settings = renderHook(() => useDesktopAppUpdater());

    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = sidebar.result.current.installUpdate();
    });
    expect(settings.result.current.isInstalling).toBe(true);
    await act(async () => {
      expect(await settings.result.current.installUpdate()).toBeNull();
    });
    expect(mocks.installDesktopAppUpdate).toHaveBeenCalledOnce();

    await act(async () => {
      finishInstall(buildFakeInstallResult({ installed: true }));
      await first;
    });
    expect(settings.result.current.status).toBe("installed");
  });

  it("checks manually on the configured channel and reports when it last checked", async () => {
    mocks.settings.releaseChannel = "beta";
    const useDesktopAppUpdater = await loadHook();
    const { result } = renderHook(() => useDesktopAppUpdater());
    expect(result.current).toMatchObject({ isDesktopApp: true, status: "idle", isChecking: false });

    await act(async () => {
      expect(await result.current.checkForUpdates()).toEqual(buildFakeCheckResult());
    });

    expect(mocks.checkDesktopAppUpdate).toHaveBeenCalledWith({
      releaseChannel: "beta",
      intent: "manual",
    });
    expect(result.current.status).toBe("up-to-date");
    expect(result.current.lastCheckedAt).toEqual(expect.any(Number));
    expect(result.current.statusText).not.toBe("");
    expect(result.current.availableUpdate).toBeNull();
  });

  it("offers an available update for installation", async () => {
    const update = buildFakeCheckResult({
      hasUpdate: true,
      readyToInstall: true,
      latestVersion: "1.3.0",
    });
    mocks.checkDesktopAppUpdate.mockResolvedValue(update);
    const useDesktopAppUpdater = await loadHook();
    const { result } = renderHook(() => useDesktopAppUpdater());

    await act(async () => {
      await result.current.checkForUpdates();
    });

    expect(result.current.status).toBe("available");
    expect(result.current.availableUpdate).toEqual(update);
    expect(result.current.statusText).toContain("1.3.0");
  });

  it("reports a failed install through the desktop error reporter", async () => {
    const failure = new Error("signature mismatch");
    mocks.installDesktopAppUpdate.mockRejectedValue(failure);
    const useDesktopAppUpdater = await loadHook();
    const { result } = renderHook(() => useDesktopAppUpdater());

    await act(async () => {
      expect(await result.current.installUpdate()).toBeNull();
    });

    expect(mocks.reportError).toHaveBeenCalledWith(
      expect.objectContaining({
        error: failure,
        logLabel: "[DesktopUpdater] Failed to install app update",
      }),
    );
    expect(result.current).toMatchObject({
      status: "error",
      errorMessage: "signature mismatch",
      isInstalling: false,
    });
  });

  it("never talks to the updater outside the desktop app", async () => {
    mocks.isDesktopApp = false;
    mocks.settings.isLoading = false;
    const useDesktopAppUpdater = await loadHook();
    const { result } = renderHook(() => useDesktopAppUpdater());

    await act(async () => {
      expect(await result.current.checkForUpdates()).toBeNull();
      expect(await result.current.installUpdate()).toBeNull();
    });

    expect(result.current.isDesktopApp).toBe(false);
    expect(mocks.checkDesktopAppUpdate).not.toHaveBeenCalled();
    expect(mocks.installDesktopAppUpdate).not.toHaveBeenCalled();
  });
});
