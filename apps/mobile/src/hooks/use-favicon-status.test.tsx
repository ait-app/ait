/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFaviconStatus } from "./use-favicon-status";

interface FakeAgent {
  status: string;
  requiresAttention?: boolean;
  pendingPermissionCount?: number;
}

const env = vi.hoisted(() => ({
  native: false,
  electronMac: false,
  agents: [] as unknown[],
  statuses: [] as string[],
  demand: [] as unknown[],
  setBadgeCount: undefined as unknown,
}));

vi.mock("@/constants/platform", () => ({
  get isNative() {
    return env.native;
  },
}));
vi.mock("@/constants/layout", () => ({ getIsElectronRuntimeMac: () => env.electronMac }));
vi.mock("./use-aggregated-agents", () => ({
  useAggregatedAgents: (options: unknown) => {
    env.demand.push(options);
    return { agents: env.agents };
  },
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspaceStatusesForBadges: () => env.statuses,
}));
vi.mock("@/desktop/host", () => ({
  getDesktopHost: () => ({
    window: { getCurrentWindow: () => ({ setBadgeCount: env.setBadgeCount }) },
  }),
}));

function setAgents(agents: FakeAgent[]): void {
  env.agents = agents;
}

let prefersDark = true;
const schemeListeners = new Set<(event: { matches: boolean }) => void>();

function setSystemScheme(dark: boolean): void {
  prefersDark = dark;
  act(() => {
    for (const listener of schemeListeners) listener({ matches: dark });
  });
}

function faviconPath(): string {
  const link = document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) throw new Error("No favicon link");
  return new URL(link.href).pathname;
}

beforeEach(() => {
  env.native = false;
  env.electronMac = false;
  env.agents = [];
  env.statuses = [];
  env.demand.length = 0;
  env.setBadgeCount = vi.fn(async () => {});
  prefersDark = true;
  schemeListeners.clear();
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        media: query,
        get matches() {
          return prefersDark;
        },
        addEventListener: (_event: string, listener: (event: { matches: boolean }) => void) =>
          schemeListeners.add(listener),
        removeEventListener: (_event: string, listener: (event: { matches: boolean }) => void) =>
          schemeListeners.delete(listener),
      }) as unknown as MediaQueryList,
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.head.querySelector('link[rel="icon"]')?.remove();
});

describe("useFaviconStatus", () => {
  it("creates the favicon link and shows the idle icon for the system theme", () => {
    renderHook(() => useFaviconStatus());

    const link = document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
    expect(link?.type).toBe("image/png");
    expect(faviconPath()).toBe("/assets/images/favicon-dark.png");
    expect(env.demand[0]).toEqual({ demand: true });
  });

  it("shows running over attention, and attention for waiting or permission-blocked agents", () => {
    setAgents([{ status: "idle", requiresAttention: true }, { status: "running" }]);
    const view = renderHook(() => useFaviconStatus());
    expect(faviconPath()).toBe("/assets/images/favicon-dark-running.png");

    setAgents([{ status: "idle", requiresAttention: true }]);
    view.rerender();
    expect(faviconPath()).toBe("/assets/images/favicon-dark-attention.png");

    setAgents([{ status: "idle", pendingPermissionCount: 2 }]);
    view.rerender();
    expect(faviconPath()).toBe("/assets/images/favicon-dark-attention.png");

    setAgents([{ status: "idle" }]);
    view.rerender();
    expect(faviconPath()).toBe("/assets/images/favicon-dark.png");
  });

  it("reuses an existing favicon link and follows system theme changes", () => {
    const existing = document.createElement("link");
    existing.rel = "icon";
    document.head.append(existing);
    prefersDark = false;
    const view = renderHook(() => useFaviconStatus());

    expect(document.head.querySelectorAll('link[rel="icon"]')).toHaveLength(1);
    expect(faviconPath()).toBe("/assets/images/favicon-light.png");

    setSystemScheme(true);
    expect(faviconPath()).toBe("/assets/images/favicon-dark.png");

    view.unmount();
    expect(schemeListeners.size).toBe(0);
  });

  it("sets the macOS dock badge to the number of workspaces needing action", async () => {
    env.electronMac = true;
    env.statuses = ["attention", "running", "needs_input", "failed", "done"];
    const view = renderHook(() => useFaviconStatus());
    expect(env.setBadgeCount).toHaveBeenCalledExactlyOnceWith(3);

    // Same count from a new status list: nothing to send.
    env.statuses = ["failed", "failed", "attention"];
    view.rerender();
    expect(env.setBadgeCount).toHaveBeenCalledOnce();

    env.statuses = ["running"];
    view.rerender();
    expect(env.setBadgeCount).toHaveBeenLastCalledWith(undefined);
  });

  it("leaves the dock alone off macOS and tolerates a window without badge support", () => {
    env.statuses = ["attention"];
    const other = renderHook(() => useFaviconStatus());
    expect(env.setBadgeCount).not.toHaveBeenCalled();
    other.unmount();

    env.electronMac = true;
    env.setBadgeCount = undefined;
    expect(() => renderHook(() => useFaviconStatus())).not.toThrow();
    expect(faviconPath()).toBe("/assets/images/favicon-dark.png");
  });

  it("warns instead of failing when the dock badge cannot be set", async () => {
    env.electronMac = true;
    env.statuses = ["attention"];
    const failure = new Error("window closed");
    env.setBadgeCount = vi.fn(async () => {
      throw failure;
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    renderHook(() => useFaviconStatus());

    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        "[useFaviconStatus] Failed to update macOS dock badge",
        failure,
      ),
    );
  });

  it("does nothing on a phone", () => {
    env.native = true;
    env.electronMac = true;
    env.statuses = ["attention"];
    setAgents([{ status: "running" }]);

    renderHook(() => useFaviconStatus());

    expect(document.head.querySelector('link[rel="icon"]')).toBeNull();
    expect(env.setBadgeCount).not.toHaveBeenCalled();
    expect(env.demand[0]).toEqual({ demand: false });
    expect(schemeListeners.size).toBe(0);
  });
});
