/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopDaemonStatus } from "@/desktop/daemon/desktop-daemon";
import { i18n } from "@/i18n/i18next";

const mocks = vi.hoisted(() => ({
  reportError: vi.fn(),
  confirmDialog: vi.fn(),
  startDesktopDaemon: vi.fn(),
  stopDesktopDaemon: vi.fn(),
  upsertDesktopDaemonConnection: vi.fn(),
}));

vi.mock("@/desktop/hooks/desktop-ipc-error", () => ({
  useDesktopIpcErrorReporter: () => mocks.reportError,
}));
vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  startDesktopDaemon: mocks.startDesktopDaemon,
  stopDesktopDaemon: mocks.stopDesktopDaemon,
}));
vi.mock("@/runtime/host-runtime", () => ({ getHostRuntimeStore: () => ({}) }));
vi.mock("@/runtime/daemon-start-service", () => ({
  upsertDesktopDaemonConnection: mocks.upsertDesktopDaemonConnection,
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));

import { useBuiltInDaemonManagement } from "./use-built-in-daemon-management";

const RUNNING_STATUS = { status: "running", ownedByDesktop: true } as DesktopDaemonStatus;

interface ManagementOverrides {
  manageBuiltInDaemon?: boolean;
  daemonStatus?: DesktopDaemonStatus | null;
}

function renderManagement(
  updateSettings: (next: object) => Promise<unknown>,
  overrides: ManagementOverrides = {},
) {
  const setStatus = vi.fn();
  const refreshStatus = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const view = renderHook(
    () =>
      useBuiltInDaemonManagement({
        daemonStatus: overrides.daemonStatus ?? null,
        settings: {
          manageBuiltInDaemon: overrides.manageBuiltInDaemon ?? false,
          keepRunningAfterQuit: false,
          listen: "127.0.0.1:0",
        },
        updateSettings,
        setStatus,
        refreshStatus,
      }),
    { wrapper },
  );
  return { ...view, setStatus, refreshStatus };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.startDesktopDaemon.mockResolvedValue(RUNNING_STATUS);
  mocks.upsertDesktopDaemonConnection.mockResolvedValue({ ok: true });
  mocks.confirmDialog.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useBuiltInDaemonManagement", () => {
  it("leaves a failed settings save to the settings mutation, which already reported it", async () => {
    const { result } = renderManagement(async () => {
      throw new Error("disk unavailable");
    });

    await act(async () => {
      expect(await result.current.enable()).toBeNull();
    });

    expect(mocks.startDesktopDaemon).not.toHaveBeenCalled();
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("still reports a daemon failure that happens after the settings saved", async () => {
    mocks.startDesktopDaemon.mockRejectedValue(new Error("spawn failed"));
    const { result } = renderManagement(async () => undefined);

    await act(async () => {
      expect(await result.current.enable()).toBeNull();
    });

    expect(mocks.reportError).toHaveBeenCalledTimes(1);
    expect(mocks.reportError).toHaveBeenCalledWith(
      expect.objectContaining({
        logLabel: "[Settings] Failed to update built-in daemon management",
      }),
    );
  });

  it("turns management on from the settings switch and publishes the new status", async () => {
    const saved: object[] = [];
    const { result, setStatus, refreshStatus } = renderManagement(async (next) => {
      saved.push(next);
    });

    act(() => result.current.toggle());

    await waitFor(() => expect(setStatus).toHaveBeenCalledWith(RUNNING_STATUS));
    expect(saved).toEqual([{ manageBuiltInDaemon: true }]);
    expect(mocks.upsertDesktopDaemonConnection).toHaveBeenCalledWith({}, RUNNING_STATUS);
    expect(refreshStatus).toHaveBeenCalledTimes(1);
    expect(mocks.confirmDialog).not.toHaveBeenCalled();
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("refreshes the status when the started daemon could not be registered as a host", async () => {
    mocks.upsertDesktopDaemonConnection.mockResolvedValue({ ok: false, error: "no listen" });
    const { result, setStatus, refreshStatus } = renderManagement(async () => undefined);

    await act(async () => {
      expect(await result.current.enable()).toBeNull();
    });

    expect(refreshStatus).toHaveBeenCalledTimes(1);
    expect(setStatus).not.toHaveBeenCalled();
    expect(mocks.reportError).toHaveBeenCalledWith(
      expect.objectContaining({ message: i18n.t("desktop.daemon.management.registrationFailed") }),
    );
  });

  it("pauses management and stops the daemon it owns once the user confirms", async () => {
    const stopped = { status: "stopped", ownedByDesktop: true } as DesktopDaemonStatus;
    mocks.stopDesktopDaemon.mockResolvedValue(stopped);
    const saved: object[] = [];
    const { result, setStatus } = renderManagement(
      async (next) => {
        saved.push(next);
      },
      { manageBuiltInDaemon: true, daemonStatus: RUNNING_STATUS },
    );

    act(() => result.current.toggle());

    await waitFor(() => expect(setStatus).toHaveBeenCalledWith(stopped));
    expect(mocks.confirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({ destructive: true }),
    );
    expect(saved).toEqual([{ manageBuiltInDaemon: false }]);
    expect(mocks.stopDesktopDaemon).toHaveBeenCalledWith("settings");
    expect(mocks.startDesktopDaemon).not.toHaveBeenCalled();
  });

  it("changes nothing when pausing is not confirmed", async () => {
    mocks.confirmDialog.mockResolvedValue(false);
    const updateSettings = vi.fn(async () => undefined);
    const { result, setStatus, refreshStatus } = renderManagement(updateSettings, {
      manageBuiltInDaemon: true,
      daemonStatus: { status: "running", ownedByDesktop: false } as DesktopDaemonStatus,
    });

    act(() => result.current.toggle());

    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.isUpdating).toBe(false));
    expect(updateSettings).not.toHaveBeenCalled();
    expect(mocks.stopDesktopDaemon).not.toHaveBeenCalled();
    expect(setStatus).not.toHaveBeenCalled();
    expect(refreshStatus).not.toHaveBeenCalled();
  });

  it("ignores further presses while a change is in progress", async () => {
    let finishStart!: (status: DesktopDaemonStatus) => void;
    mocks.startDesktopDaemon.mockReturnValue(
      new Promise<DesktopDaemonStatus>((resolve) => {
        finishStart = resolve;
      }),
    );
    const { result, setStatus } = renderManagement(async () => undefined);

    act(() => result.current.toggle());
    await waitFor(() => expect(result.current.isUpdating).toBe(true));
    act(() => result.current.toggle());
    await act(async () => {
      expect(await result.current.enable()).toBeNull();
    });
    expect(mocks.startDesktopDaemon).toHaveBeenCalledTimes(1);

    await act(async () => finishStart(RUNNING_STATUS));
    await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(1));
  });
});
