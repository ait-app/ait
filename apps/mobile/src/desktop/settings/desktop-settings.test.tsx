/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";

const mocks = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("@/contexts/toast-context", () => {
  const toast = { show: vi.fn(), error: mocks.toastError };
  return { useToast: () => toast };
});
// The shared helper caches a positive answer for the whole process.
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  getIsElectron: () => Boolean(window.paseoDesktop),
}));

import {
  DEFAULT_DESKTOP_SETTINGS,
  loadDesktopSettings,
  useDesktopSettings,
} from "./desktop-settings";

type Invocation = [command: string, args: Record<string, unknown> | undefined];

let invocations: Invocation[];
let stored: unknown;
let respondToPatch: (args: Record<string, unknown> | undefined) => Promise<unknown>;

function installDesktop(): void {
  invocations = [];
  stored = {
    releaseChannel: "beta",
    notifications: { enabled: true, playSound: false },
    daemon: { manageBuiltInDaemon: false, keepRunningAfterQuit: true, listen: "0.0.0.0:7316" },
  };
  respondToPatch = async () => stored;
  window.paseoDesktop = {
    invoke: async (command, args) => {
      invocations.push([command, args]);
      if (command === "get_desktop_settings") return stored;
      if (command === "patch_desktop_settings") return respondToPatch(args);
      throw new Error(`Unexpected desktop command ${command}`);
    },
  };
}

function renderSettings(watchChanges = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useDesktopSettings({ watchChanges }), { wrapper });
}

beforeEach(() => {
  installDesktop();
  mocks.toastError.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  delete window.paseoDesktop;
  vi.restoreAllMocks();
});

describe("loadDesktopSettings", () => {
  it("returns the defaults outside the desktop app without touching IPC", async () => {
    delete window.paseoDesktop;

    await expect(loadDesktopSettings()).resolves.toEqual(DEFAULT_DESKTOP_SETTINGS);
  });

  it("returns the settings persisted by the main process", async () => {
    await expect(loadDesktopSettings()).resolves.toEqual({
      releaseChannel: "beta",
      remoteDesktop: { unattendedAccess: false },
      notifications: { enabled: true, playSound: false },
      daemon: { manageBuiltInDaemon: false, keepRunningAfterQuit: true, listen: "0.0.0.0:7316" },
    });
  });

  it.each([
    ["a non-object payload", "corrupt"],
    ["missing sections", {}],
    [
      "fields of the wrong type",
      {
        releaseChannel: "nightly",
        remoteDesktop: { unattendedAccess: "true" },
        notifications: { enabled: "no", playSound: "yes" },
        daemon: { manageBuiltInDaemon: 1, keepRunningAfterQuit: null, listen: "not an address" },
      },
    ],
  ])("falls back to defaults for %s", async (_label, payload) => {
    stored = payload;

    await expect(loadDesktopSettings()).resolves.toEqual(DEFAULT_DESKTOP_SETTINGS);
  });
});

describe("useDesktopSettings", () => {
  it("exposes defaults while loading, then the persisted settings", async () => {
    const { result } = renderSettings();
    expect(result.current).toMatchObject({
      settings: DEFAULT_DESKTOP_SETTINGS,
      isLoading: true,
      isSaving: false,
      error: null,
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.settings.releaseChannel).toBe("beta");
    expect(result.current.settings.daemon.listen).toBe("0.0.0.0:7316");
  });

  it("applies an update optimistically and then adopts what the main process stored", async () => {
    let finishSave!: (value: unknown) => void;
    respondToPatch = () =>
      new Promise((resolve) => {
        finishSave = resolve;
      });
    const { result } = renderSettings();
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    let saving!: Promise<void>;
    act(() => {
      saving = result.current.updateSettings({
        releaseChannel: "stable",
        remoteDesktop: { unattendedAccess: true },
        notifications: { playSound: true },
        daemon: { keepRunningAfterQuit: false },
      });
    });

    await waitFor(() => expect(result.current.isSaving).toBe(true));
    expect(result.current.settings).toEqual({
      releaseChannel: "stable",
      remoteDesktop: { unattendedAccess: true },
      notifications: { enabled: true, playSound: true },
      daemon: { manageBuiltInDaemon: false, keepRunningAfterQuit: false, listen: "0.0.0.0:7316" },
    });
    expect(invocations.at(-1)).toEqual([
      "patch_desktop_settings",
      {
        releaseChannel: "stable",
        remoteDesktop: { unattendedAccess: true },
        notifications: { playSound: true },
        daemon: { keepRunningAfterQuit: false },
      },
    ]);

    await act(async () => {
      finishSave({
        releaseChannel: "stable",
        notifications: { playSound: true },
        daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: false, listen: "127.0.0.1:0" },
      });
      await saving;
    });

    await waitFor(() => expect(result.current.isSaving).toBe(false));
    expect(result.current.settings.daemon).toEqual({
      manageBuiltInDaemon: true,
      keepRunningAfterQuit: false,
      listen: "127.0.0.1:0",
    });
  });

  it("sends only the sections that changed", async () => {
    const { result } = renderSettings();
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.updateSettings({ notifications: { playSound: true } });
    });

    expect(invocations.at(-1)).toEqual([
      "patch_desktop_settings",
      { notifications: { playSound: true } },
    ]);
  });

  it("refreshes visible access settings when another window changes them", async () => {
    let changed!: (value: unknown) => void;
    const stop = vi.fn();
    window.paseoDesktop!.events = {
      on(event, listener) {
        expect(event).toBe("desktop-settings-changed");
        changed = listener;
        return stop;
      },
    };
    const { result, unmount } = renderSettings(true);
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    stored = { remoteDesktop: { unattendedAccess: true } };
    act(() => changed({}));
    await waitFor(() => expect(result.current.settings.remoteDesktop.unattendedAccess).toBe(true));
    unmount();
    await waitFor(() => expect(stop).toHaveBeenCalledOnce());
  });

  it("rolls back, reports once and rethrows when saving fails", async () => {
    const failure = new Error("disk full");
    respondToPatch = async () => {
      throw failure;
    };
    const { result } = renderSettings();
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    let rejection: unknown;
    await act(async () => {
      rejection = await result.current.updateSettings({ releaseChannel: "stable" }).catch((e) => e);
    });

    expect(rejection).toBe(failure);
    expect(result.current.settings.releaseChannel).toBe("beta");
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledWith(i18n.t("desktop.settings.saveFailed"));
    expect(console.error).toHaveBeenCalledWith(
      "[DesktopSettings] Failed to save settings",
      failure,
    );
  });

  it("keeps defaults and reports a failed load", async () => {
    window.paseoDesktop = {
      invoke: async () => {
        throw new Error("settings unreadable");
      },
    };
    const { result } = renderSettings();

    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));

    expect(result.current.settings).toEqual(DEFAULT_DESKTOP_SETTINGS);
    expect(mocks.toastError).toHaveBeenCalledWith(i18n.t("desktop.settings.loadFailed"));
  });

  it("explains an active session, rolls back the switch and allows retry after disconnect", async () => {
    const failure = new Error(
      "Error invoking remote method 'ait:invoke': Error: desktop_session_active",
    );
    const updates = { remoteDesktop: { unattendedAccess: true } };
    const patch = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(updates);
    respondToPatch = patch;
    const { result } = renderSettings(true);
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await expect(result.current.updateSettings(updates)).rejects.toBe(failure);
    });
    await waitFor(() => expect(result.current.settings.remoteDesktop.unattendedAccess).toBe(false));
    expect(result.current.isSaving).toBe(false);
    expect(result.current.error).toBeNull();
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
      i18n.t("remoteDesktop.unattendedAccessSessionActive"),
    );

    await act(async () => {
      await result.current.updateSettings(updates);
    });
    await waitFor(() => expect(result.current.settings.remoteDesktop.unattendedAccess).toBe(true));
    expect(patch).toHaveBeenCalledTimes(2);
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
  });

  it("does not try to save outside the desktop app", async () => {
    delete window.paseoDesktop;
    const { result } = renderSettings();
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.updateSettings({ releaseChannel: "beta" });
    });

    expect(result.current.settings).toEqual(DEFAULT_DESKTOP_SETTINGS);
    expect(result.current.isSaving).toBe(false);
  });
});
