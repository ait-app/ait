/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSelectUsageHost, useUsageHostId, useUsageSettingsHostId } from "./hosts";
import type { UsageHost } from "./model";
import { DEFAULT_USAGE_PREFERENCES, type UsagePreferences } from "./preferences";

type UsageUpdate = (current: { usage: UsagePreferences }) => { usage: UsagePreferences };

const state = vi.hoisted(() => ({
  hosts: [] as { serverId: string; label: string }[],
  usageHosts: [] as unknown[],
  usage: { displayAs: "used", pins: null, serverId: null } as unknown,
  active: null as { serverId: string } | null,
  last: null as { serverId: string } | null,
  updateSettings: undefined as unknown,
}));

vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => state.hosts }));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: { usage: state.usage },
    updateSettings: state.updateSettings,
  }),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => state.active,
  useLastWorkspaceSelection: () => state.last,
}));
vi.mock("./queries", () => ({ useUsageHosts: () => state.usageHosts }));

function usageHost(serverId: string, flags: Partial<UsageHost> = {}): UsageHost {
  return { serverId, label: serverId, isConnected: true, supportsUsage: true, ...flags };
}

function setUsageHosts(hosts: UsageHost[]) {
  state.usageHosts = hosts;
  state.hosts = hosts.map((host) => ({ serverId: host.serverId, label: host.label }));
}

function setPickedHost(serverId: string | null) {
  state.usage = { ...DEFAULT_USAGE_PREFERENCES, serverId };
}

beforeEach(() => {
  setUsageHosts([usageHost("laptop"), usageHost("server"), usageHost("desktop")]);
  setPickedHost(null);
  state.active = null;
  state.last = null;
  state.updateSettings = vi.fn(async () => {});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useUsageHostId", () => {
  it("reads the first reporting host when nothing is picked and no workspace was visited", () => {
    expect(renderHook(() => useUsageHostId()).result.current).toBe("laptop");
  });

  it("follows the active workspace's host, then the last workspace visited", () => {
    state.last = { serverId: "desktop" };
    expect(renderHook(() => useUsageHostId()).result.current).toBe("desktop");

    state.active = { serverId: "server" };
    expect(renderHook(() => useUsageHostId()).result.current).toBe("server");
  });

  it("prefers the host the user picked over the active workspace's", () => {
    state.active = { serverId: "server" };
    setPickedHost("desktop");

    expect(renderHook(() => useUsageHostId()).result.current).toBe("desktop");
  });

  it("skips a picked host that is offline", () => {
    setUsageHosts([usageHost("laptop"), usageHost("server", { isConnected: false })]);
    setPickedHost("server");

    expect(renderHook(() => useUsageHostId()).result.current).toBe("laptop");
  });

  it("has no host while none reports usage", () => {
    setUsageHosts([usageHost("laptop", { supportsUsage: false })]);

    expect(renderHook(() => useUsageHostId()).result.current).toBeNull();
  });
});

describe("useUsageSettingsHostId", () => {
  it("opens the picked host's page even when it cannot report usage", () => {
    setUsageHosts([usageHost("laptop"), usageHost("old", { supportsUsage: false })]);
    setPickedHost("old");

    expect(renderHook(() => useUsageSettingsHostId()).result.current).toBe("old");
  });

  it("opens the first host's page when none is connected, and nothing without hosts", () => {
    setUsageHosts([usageHost("laptop", { isConnected: false })]);
    expect(renderHook(() => useUsageSettingsHostId()).result.current).toBe("laptop");

    setUsageHosts([]);
    expect(renderHook(() => useUsageSettingsHostId()).result.current).toBeNull();
  });
});

describe("useSelectUsageHost", () => {
  it("saves the pick in the device's usage preferences, keeping the other preferences", () => {
    const updateSettings = vi.fn(async (_update: UsageUpdate) => {});
    state.updateSettings = updateSettings;
    const { result } = renderHook(() => useSelectUsageHost());

    act(() => result.current("server"));

    expect(updateSettings).toHaveBeenCalledOnce();
    const update = updateSettings.mock.calls[0][0];
    const current: UsagePreferences = {
      displayAs: "remaining",
      pins: [{ sourceId: "codex", windowId: "primary" }],
      serverId: "laptop",
    };
    expect(update({ usage: current })).toEqual({ usage: { ...current, serverId: "server" } });
  });

  it("swallows a failed save, which the settings hook has already logged", async () => {
    const failure = Promise.reject(new Error("storage full"));
    const handled = vi.spyOn(failure, "catch");
    state.updateSettings = vi.fn(() => failure);
    const { result } = renderHook(() => useSelectUsageHost());

    act(() => result.current("server"));

    // The rejection is handled where the save was started, and settles without a value.
    expect(handled).toHaveBeenCalledOnce();
    await expect(handled.mock.results[0].value).resolves.toBeUndefined();
  });
});
