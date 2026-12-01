// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ web: true }));
vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return platform.web;
  },
}));

const {
  replaceBrowserRouteWithCanonicalHostWorkspaceRoute,
  stripHostWorkspaceRouteEchoSearchFromBrowserUrlAfterCommit,
} = await import("./host-route-browser");
const { buildHostWorkspaceRoute } = await import("./host-routes");

const workspaceRoute = buildHostWorkspaceRoute("server-1", "/repo/app");

beforeEach(() => {
  platform.web = true;
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function currentUrl(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

describe("replaceBrowserRouteWithCanonicalHostWorkspaceRoute", () => {
  it("replaces the URL without the echoed workspace selection", () => {
    replaceBrowserRouteWithCanonicalHostWorkspaceRoute(`${workspaceRoute}?serverId=server-1&tab=x`);
    expect(currentUrl()).toBe(`${workspaceRoute}?tab=x`);
  });

  it("leaves the URL alone outside the web runtime", () => {
    platform.web = false;
    replaceBrowserRouteWithCanonicalHostWorkspaceRoute(`${workspaceRoute}?tab=x`);
    expect(currentUrl()).toBe("/");
  });
});

describe("stripHostWorkspaceRouteEchoSearchFromBrowserUrlAfterCommit", () => {
  it("strips the echoed selection after the current commit", () => {
    window.history.replaceState(null, "", `${workspaceRoute}?serverId=server-1#log`);
    stripHostWorkspaceRouteEchoSearchFromBrowserUrlAfterCommit();
    expect(currentUrl()).toBe(`${workspaceRoute}?serverId=server-1#log`);

    vi.runAllTimers(); // virtual time
    expect(currentUrl()).toBe(`${workspaceRoute}#log`);
  });

  it("does not touch history when the URL is already canonical", () => {
    window.history.replaceState(null, "", `${workspaceRoute}?tab=x`);
    const replace = vi.spyOn(window.history, "replaceState");
    stripHostWorkspaceRouteEchoSearchFromBrowserUrlAfterCommit();
    vi.runAllTimers(); // virtual time
    expect(replace).not.toHaveBeenCalled();
    expect(currentUrl()).toBe(`${workspaceRoute}?tab=x`);
  });

  it("schedules nothing outside the web runtime", () => {
    platform.web = false;
    stripHostWorkspaceRouteEchoSearchFromBrowserUrlAfterCommit();
    expect(vi.getTimerCount()).toBe(0);
  });
});
