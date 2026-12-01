import { router } from "expo-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { navigateToLastWorkspace } from "@/stores/navigation-active-workspace-store";
import { openHostOverview, openProjectSettings, returnFromSettings } from "./settings-navigation";

// Self-contained double: the global setup mock predates dismissTo, and
// extending it via importMock from inside a factory would recurse.
vi.mock("expo-router", () => ({
  router: {
    push: vi.fn(),
    replace: vi.fn(),
    dismissTo: vi.fn(),
    back: vi.fn(),
    navigate: vi.fn(),
  },
}));

vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToLastWorkspace: vi.fn(() => false),
}));

describe("returnFromSettings", () => {
  beforeEach(() => {
    vi.mocked(router.dismissTo).mockClear();
    vi.mocked(router.replace).mockClear();
  });

  it("returns from a nested profile editor to the host's agents section", () => {
    returnFromSettings({ kind: "agentProfile", serverId: "host a", profileId: "p1" });
    expect(router.dismissTo).toHaveBeenCalledWith("/settings/hosts/host%20a/agents");
  });

  it("returns from the create form to the same agents section", () => {
    returnFromSettings({ kind: "agentProfile", serverId: "h1", profileId: null });
    expect(router.dismissTo).toHaveBeenCalledWith("/settings/hosts/h1/agents");
  });

  it("returns from a project detail to the host's project list", () => {
    returnFromSettings({ kind: "project", serverId: "h1", projectId: "proj" });
    expect(router.dismissTo).toHaveBeenCalledWith("/settings/hosts/h1/projects");
  });

  it("returns from a host section to the settings root", () => {
    returnFromSettings({ kind: "host", serverId: "h1", section: "agents" });
    expect(router.dismissTo).toHaveBeenCalledWith("/settings");
  });
});

describe("settings navigation entry points", () => {
  beforeEach(() => {
    vi.mocked(router.push).mockClear();
    vi.mocked(router.replace).mockClear();
    vi.mocked(navigateToLastWorkspace).mockReset();
  });

  it("opens a host's overview and a project's settings", () => {
    openHostOverview("host a");
    openProjectSettings("h1", "proj 1");
    expect(vi.mocked(router.push).mock.calls).toEqual([
      ["/settings/hosts/host%20a/host"],
      ["/settings/hosts/h1/projects/proj%201"],
    ]);
  });

  it("returns from the settings root to the last workspace when there is one", () => {
    vi.mocked(navigateToLastWorkspace).mockReturnValue(true);
    returnFromSettings({ kind: "root" });
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("returns from the settings root to opening a project otherwise", () => {
    vi.mocked(navigateToLastWorkspace).mockReturnValue(false);
    returnFromSettings({ kind: "root" });
    expect(router.replace).toHaveBeenCalledWith("/open-project");
  });
});
