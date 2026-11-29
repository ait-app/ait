/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useLocalSearchParams, usePathname } from "expo-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LAST_WORKSPACE_SELECTION_STORAGE_KEY } from "@/stores/last-workspace-selection";
import { buildHostWorkspaceOpenRoute, buildHostWorkspaceRoute } from "@/utils/host-routes";

type NavigationModule = typeof import("./index");

const mocks = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  sessions: {} as Record<string, unknown>,
  layoutHydrated: true,
  openTab: vi.fn(),
  navigateToHostWorkspaceRoute: vi.fn(),
  stripRouteEcho: vi.fn(),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (key: string) => mocks.storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      mocks.storage.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      mocks.storage.delete(key);
    }),
  },
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: { getState: () => ({ sessions: mocks.sessions }) },
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStore: {
    persist: { hasHydrated: () => mocks.layoutHydrated },
    getState: () => ({ openTab: mocks.openTab }),
  },
}));
vi.mock("@/navigation/workspace-route-navigation", () => ({
  navigateToHostWorkspaceRoute: mocks.navigateToHostWorkspaceRoute,
}));
vi.mock("@/utils/host-route-browser", () => ({
  stripHostWorkspaceRouteEchoSearchFromBrowserUrlAfterCommit: mocks.stripRouteEcho,
}));

const SELECTION = { serverId: "host", workspaceId: "ws-1" };
const WORKSPACE_ROUTE = buildHostWorkspaceRoute("host", "ws-1");

async function loadStore(): Promise<NavigationModule> {
  vi.resetModules();
  const store = await import("./index");
  // The module hydrates the remembered selection from storage as it loads.
  await waitFor(() =>
    expect(renderHook(() => store.useIsLastWorkspaceSelectionHydrated()).result.current).toBe(true),
  );
  cleanup();
  return store;
}

function showRoute(pathname: string, params: Record<string, string> = {}) {
  vi.mocked(usePathname).mockReturnValue(pathname);
  vi.mocked(useLocalSearchParams).mockReturnValue(params);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.storage.clear();
  mocks.sessions = {};
  mocks.layoutHydrated = true;
  showRoute("/settings");
});
afterEach(() => {
  cleanup();
  showRoute("/");
  vi.mocked(useLocalSearchParams).mockReturnValue({});
});

describe("navigation active workspace store", () => {
  it("restores the last workspace remembered in storage", async () => {
    mocks.storage.set(LAST_WORKSPACE_SELECTION_STORAGE_KEY, JSON.stringify(SELECTION));
    const store = await loadStore();
    expect(store.getLastWorkspaceSelection()).toEqual(SELECTION);
    expect(renderHook(() => store.useLastWorkspaceSelection()).result.current).toEqual(SELECTION);
  });

  it("starts with no last workspace and discards a stored value it cannot read", async () => {
    mocks.storage.set(LAST_WORKSPACE_SELECTION_STORAGE_KEY, "{not json");
    const store = await loadStore();
    expect(store.getLastWorkspaceSelection()).toBeNull();
    await waitFor(() =>
      expect(mocks.storage.has(LAST_WORKSPACE_SELECTION_STORAGE_KEY)).toBe(false),
    );
    expect(store.navigateToLastWorkspace()).toBe(false);
    expect(mocks.navigateToHostWorkspaceRoute).not.toHaveBeenCalled();
  });

  it("navigates to a workspace, remembers it and cleans the route echo from the URL", async () => {
    const store = await loadStore();
    const lastSelection = renderHook(() => store.useLastWorkspaceSelection());
    let route = "";
    act(() => {
      route = store.navigateToWorkspace(SELECTION);
    });

    expect(route).toBe(WORKSPACE_ROUTE);
    expect(mocks.navigateToHostWorkspaceRoute).toHaveBeenCalledExactlyOnceWith(WORKSPACE_ROUTE);
    expect(mocks.stripRouteEcho).toHaveBeenCalledOnce();
    expect(lastSelection.result.current).toEqual(SELECTION);
    await waitFor(() =>
      expect(mocks.storage.get(LAST_WORKSPACE_SELECTION_STORAGE_KEY)).toBe(
        JSON.stringify(SELECTION),
      ),
    );
    expect(mocks.openTab).not.toHaveBeenCalled();
  });

  it("reveals the agent that needs attention when entering its workspace", async () => {
    mocks.sessions = {
      host: {
        workspaces: new Map([["ws-1", { id: "ws-1" }]]),
        agents: new Map([
          ["quiet", { id: "quiet", workspaceId: "ws-1", requiresAttention: false }],
          [
            "blocked",
            {
              id: "blocked",
              workspaceId: "ws-1",
              requiresAttention: true,
              attentionReason: "permission",
              attentionTimestamp: new Date("2026-01-01T00:00:00Z"),
            },
          ],
          [
            "elsewhere",
            {
              id: "elsewhere",
              workspaceId: "ws-2",
              requiresAttention: true,
              attentionReason: "permission",
              attentionTimestamp: new Date("2025-01-01T00:00:00Z"),
            },
          ],
        ]),
      },
    };
    const store = await loadStore();
    store.navigateToWorkspace(SELECTION);
    expect(mocks.openTab).toHaveBeenCalledExactlyOnceWith({
      workspaceKey: "host:ws-1",
      target: { kind: "agent", agentId: "blocked" },
      intent: "reveal",
    });
  });

  it("opens no tab for a host whose session has not been set up", async () => {
    const store = await loadStore();
    expect(store.navigateToWorkspace({ serverId: "unknown", workspaceId: "ws-9" })).toBe(
      buildHostWorkspaceRoute("unknown", "ws-9"),
    );
    expect(mocks.openTab).not.toHaveBeenCalled();
  });

  it("defers opening an agent to the route while the workspace layout is still loading", async () => {
    mocks.sessions = {
      host: { workspaces: new Map([["ws-1", { id: "ws-1" }]]), agents: new Map() },
    };
    mocks.layoutHydrated = false;
    const store = await loadStore();
    const route = store.navigateToWorkspace({
      ...SELECTION,
      target: { kind: "agent", agentId: "a1" },
    });
    expect(route).toBe(buildHostWorkspaceOpenRoute("host", "ws-1", "agent:a1"));
    expect(mocks.navigateToHostWorkspaceRoute).toHaveBeenCalledExactlyOnceWith(route);
    expect(mocks.openTab).not.toHaveBeenCalled();
  });

  it("returns to the last workspace when one is remembered", async () => {
    mocks.storage.set(LAST_WORKSPACE_SELECTION_STORAGE_KEY, JSON.stringify(SELECTION));
    const store = await loadStore();
    expect(store.navigateToLastWorkspace()).toBe(true);
    expect(mocks.navigateToHostWorkspaceRoute).toHaveBeenCalledExactlyOnceWith(WORKSPACE_ROUTE);
  });

  it("reads the active workspace from a workspace route and remembers it", async () => {
    const store = await loadStore();
    showRoute(WORKSPACE_ROUTE);
    const active = renderHook(() => store.useActiveWorkspaceSelection());
    expect(active.result.current).toEqual(SELECTION);
    expect(store.getLastWorkspaceSelection()).toEqual(SELECTION);
  });

  it("reads the active workspace from the root route's params", async () => {
    const store = await loadStore();
    showRoute("/", SELECTION);
    expect(renderHook(() => store.useActiveWorkspaceSelection()).result.current).toEqual(SELECTION);
  });

  it("has no active workspace on other screens and leaves the remembered one alone", async () => {
    mocks.storage.set(LAST_WORKSPACE_SELECTION_STORAGE_KEY, JSON.stringify(SELECTION));
    const store = await loadStore();
    showRoute("/settings", { serverId: "host", workspaceId: "ws-2" });
    expect(renderHook(() => store.useActiveWorkspaceSelection()).result.current).toBeNull();
    expect(store.getLastWorkspaceSelection()).toEqual(SELECTION);
  });
});
