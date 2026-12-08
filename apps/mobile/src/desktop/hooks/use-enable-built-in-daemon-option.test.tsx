/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  routerPush: vi.fn(),
  hosts: [] as Array<{ serverId: string }>,
  upsertConnectionFromListen: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("expo-router", () => ({ router: { push: mocks.routerPush } }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => mocks.hosts,
  getHostRuntimeStore: () => ({ upsertConnectionFromListen: mocks.upsertConnectionFromListen }),
}));
vi.mock("@/contexts/toast-context", () => {
  const toast = { show: vi.fn(), error: mocks.toastError };
  return { useToast: () => toast };
});
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => true) }));

import { useEnableBuiltInDaemonOption } from "./use-enable-built-in-daemon-option";

type Invocation = [command: string, args: Record<string, unknown> | undefined];

let invocations: Invocation[];
let startFailure: Error | null;
let statusFailure: Error | null;

function daemonStatus(patch: Record<string, unknown> = {}) {
  return {
    serverId: "srv-local",
    status: "stopped",
    listen: null,
    hostname: "workstation",
    pid: null,
    home: "/home/dev/.ait",
    version: "1.2.0",
    desktopManaged: true,
    ownedByDesktop: true,
    startedAt: null,
    error: null,
    ...patch,
  };
}

function installDesktop(platform = "darwin"): void {
  invocations = [];
  startFailure = null;
  statusFailure = null;
  const settings = {
    releaseChannel: "stable",
    notifications: { enabled: true, playSound: true },
    daemon: { manageBuiltInDaemon: false, keepRunningAfterQuit: false, listen: "127.0.0.1:0" },
  };
  window.paseoDesktop = {
    platform,
    invoke: async (command, args) => {
      invocations.push([command, args]);
      switch (command) {
        case "get_desktop_settings":
          return settings;
        case "patch_desktop_settings":
          Object.assign(settings.daemon, (args as { daemon?: object } | undefined)?.daemon);
          return settings;
        case "desktop_daemon_status":
          if (statusFailure) throw statusFailure;
          return daemonStatus();
        case "desktop_daemon_logs":
          return { logPath: "/home/dev/.ait/daemon.log", contents: "" };
        case "start_desktop_daemon":
          if (startFailure) throw startFailure;
          return daemonStatus({ status: "running", pid: 4242, listen: "127.0.0.1:7316" });
        default:
          throw new Error(`Unexpected desktop command ${command}`);
      }
    },
  };
}

function renderOption() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useEnableBuiltInDaemonOption(), { wrapper });
}

function commands(): string[] {
  return invocations.map(([command]) => command);
}

beforeEach(() => {
  installDesktop();
  mocks.hosts = [];
  mocks.routerPush.mockReset();
  mocks.toastError.mockReset();
  mocks.upsertConnectionFromListen.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  delete window.paseoDesktop;
  vi.restoreAllMocks();
});

describe("useEnableBuiltInDaemonOption", () => {
  it("offers to enable the built-in daemon when this computer is not a configured host", async () => {
    mocks.hosts = [{ serverId: "srv-remote" }];
    const { result } = renderOption();
    expect(result.current.visible).toBe(false);

    await waitFor(() => expect(result.current.visible).toBe(true));
  });

  it("hides the option once the local daemon is already a host", async () => {
    mocks.hosts = [{ serverId: "srv-local" }];
    const { result } = renderOption();

    await waitFor(() => expect(commands()).toContain("desktop_daemon_logs"));
    await act(async () => {});

    expect(result.current.visible).toBe(false);
  });

  it("hides the option when the local daemon cannot be identified", async () => {
    statusFailure = new Error("ipc closed");
    const { result } = renderOption();

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());

    expect(result.current.visible).toBe(false);
  });

  it("is not offered on Windows, where there is no built-in daemon", async () => {
    installDesktop("win32");
    const { result } = renderOption();

    await waitFor(() => expect(commands()).toContain("get_desktop_settings"));

    expect(result.current.visible).toBe(false);
    expect(commands()).not.toContain("desktop_daemon_status");
  });

  it("enables management, starts the daemon and opens the new host's settings", async () => {
    const { result } = renderOption();
    await waitFor(() => expect(result.current.visible).toBe(true));

    act(() => result.current.onPress());

    await waitFor(() =>
      expect(mocks.routerPush).toHaveBeenCalledWith("/settings/hosts/srv-local/host"),
    );
    expect(invocations).toContainEqual([
      "patch_desktop_settings",
      { daemon: { manageBuiltInDaemon: true } },
    ]);
    expect(commands()).toContain("start_desktop_daemon");
    expect(mocks.upsertConnectionFromListen).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: "srv-local", listenAddress: "127.0.0.1:7316" }),
    );
  });

  it("stays on the current screen and reports the failure when the daemon will not start", async () => {
    const { result } = renderOption();
    await waitFor(() => expect(result.current.visible).toBe(true));
    startFailure = new Error("spawn failed");

    act(() => result.current.onPress());

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
    expect(mocks.routerPush).not.toHaveBeenCalled();
    expect(mocks.upsertConnectionFromListen).not.toHaveBeenCalled();
  });
});
