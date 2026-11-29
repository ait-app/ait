/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useIsLocalDaemon,
  useLocalDaemonServerId,
  useLocalDaemonServerIdState,
} from "./use-is-local-daemon";

const env = vi.hoisted(() => ({ desktop: true, getDesktopDaemonStatus: vi.fn() }));

vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  shouldUseDesktopDaemon: () => env.desktop,
  getDesktopDaemonStatus: env.getDesktopDaemonStatus,
}));

function mount<T>(hook: () => T) {
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(hook, { wrapper });
}

beforeEach(() => {
  env.desktop = true;
  env.getDesktopDaemonStatus.mockReset();
  env.getDesktopDaemonStatus.mockResolvedValue({ serverId: " local-1 " });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("local daemon identity", () => {
  it("resolves the built-in daemon's server id in the desktop app", async () => {
    const view = mount(() => ({
      id: useLocalDaemonServerId(),
      state: useLocalDaemonServerIdState(),
      isLocal: useIsLocalDaemon(" local-1 "),
      isOther: useIsLocalDaemon("remote-9"),
      isBlank: useIsLocalDaemon("  "),
    }));
    expect(view.result.current.id).toBeNull();
    expect(view.result.current.state).toEqual({ status: "loading" });
    expect(view.result.current.isLocal).toBe(false);

    await waitFor(() => expect(view.result.current.id).toBe("local-1"));
    expect(view.result.current.state).toEqual({ status: "resolved", serverId: "local-1" });
    expect(view.result.current.isLocal).toBe(true);
    expect(view.result.current.isOther).toBe(false);
    expect(view.result.current.isBlank).toBe(false);
  });

  it("keeps asking until the daemon reports an id", async () => {
    vi.useFakeTimers();
    env.getDesktopDaemonStatus.mockResolvedValue({ serverId: "" });
    const view = mount(() => useLocalDaemonServerIdState());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0); // virtual time
    });
    expect(view.result.current).toEqual({ status: "resolved", serverId: null });

    env.getDesktopDaemonStatus.mockResolvedValue({ serverId: "local-1" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500); // virtual time
    });
    expect(view.result.current).toEqual({ status: "resolved", serverId: "local-1" });

    const calls = env.getDesktopDaemonStatus.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000); // virtual time
    });
    expect(env.getDesktopDaemonStatus).toHaveBeenCalledTimes(calls);
  });

  it("reports an error when the daemon status cannot be read", async () => {
    env.getDesktopDaemonStatus.mockRejectedValue(new Error("ipc closed"));
    const view = mount(() => ({
      id: useLocalDaemonServerId(),
      state: useLocalDaemonServerIdState(),
    }));

    await waitFor(() => expect(view.result.current.state).toEqual({ status: "error" }));
    expect(view.result.current.id).toBeNull();
  });

  it("has no local daemon outside the desktop app", () => {
    env.desktop = false;
    const view = mount(() => ({
      id: useLocalDaemonServerId(),
      state: useLocalDaemonServerIdState(),
      isLocal: useIsLocalDaemon("local-1"),
    }));

    expect(view.result.current).toEqual({
      id: null,
      state: { status: "resolved", serverId: null },
      isLocal: false,
    });
    expect(env.getDesktopDaemonStatus).not.toHaveBeenCalled();
  });
});
