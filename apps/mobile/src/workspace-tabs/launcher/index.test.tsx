// @vitest-environment jsdom
import React from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { TerminalProfile } from "@ait/protocol/messages";
import { NewTabLauncherProvider, useWorkspaceTabLaunchCatalog, type NewTabLauncher } from "./index";

const h = vi.hoisted(() => ({
  experimentalFeatures: { current: false },
  terminalProfiles: { current: undefined as unknown },
  configServerIds: [] as string[],
  push: vi.fn(),
}));

vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { experimentalFeatures: h.experimentalFeatures.current } }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: (serverId: string) => {
    h.configServerIds.push(serverId);
    return {
      config:
        h.terminalProfiles.current === null
          ? null
          : { terminalProfiles: h.terminalProfiles.current },
    };
  },
}));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@/panels/panel-presentations", () => {
  const presentation = (label: string) => ({ label: () => label, icon: () => null });
  return {
    botPanelPresentation: presentation("Bot"),
    changesTreePanelPresentation: presentation("Changes"),
    filesPanelPresentation: presentation("Files"),
    workspaceSettingsPanelPresentation: presentation("Settings"),
    notebookPanelPresentation: presentation("Notebook"),
    pullRequestPanelPresentation: presentation("Pull request"),
    schedulePanelPresentation: presentation("Schedule"),
    workingDiffPanelPresentation: presentation("Diff"),
  };
});

type CatalogInput = Parameters<typeof useWorkspaceTabLaunchCatalog>[0];

function launcher(patch: Partial<NewTabLauncher> = {}): NewTabLauncher {
  return {
    showChanges: true,
    showPullRequest: true,
    showBrowser: true,
    showBot: true,
    terminalDisabled: false,
    launch: vi.fn(),
    ...patch,
  };
}

function catalog(input: Partial<CatalogInput> = {}, value: NewTabLauncher = launcher()) {
  const { result } = renderHook(
    () =>
      useWorkspaceTabLaunchCatalog({
        serverId: "local",
        purpose: "primary",
        host: "main",
        surface: "panel",
        ...input,
      }),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <NewTabLauncherProvider value={value}>{children}</NewTabLauncherProvider>
      ),
    },
  );
  return { groups: result.current, launcher: value };
}

const ids = (groups: ReturnType<typeof catalog>["groups"], group = 0) =>
  groups[group]?.items.map((item) => item.id) ?? [];

const profile = (id: string, patch: Partial<TerminalProfile> = {}): TerminalProfile => ({
  id,
  name: `Profile ${id}`,
  command: "zsh",
  ...patch,
});

beforeEach(async () => {
  await i18n.changeLanguage("en");
  h.experimentalFeatures.current = false;
  h.terminalProfiles.current = [];
  h.configServerIds.length = 0;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useWorkspaceTabLaunchCatalog", () => {
  it("requires a launcher provider", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      renderHook(() =>
        useWorkspaceTabLaunchCatalog({
          serverId: "local",
          purpose: "primary",
          host: "main",
          surface: "panel",
        }),
      ),
    ).toThrow(/NewTabLauncherProvider is required/);
    error.mockRestore();
  });

  it("lists the main pane's panels in primary order, without explorer-only ones", () => {
    const { groups } = catalog();

    expect(h.configServerIds).toContain("local");
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ id: "tabs", label: null });
    expect(ids(groups)).toEqual([
      "agent",
      "terminal",
      "diff",
      "browser",
      "pull-request",
      "schedule",
      "settings",
    ]);
    expect(groups[0]!.items.map((item) => item.label)).toEqual([
      "Agent",
      "Terminal",
      "Diff",
      "Browser",
      "Pull request",
      "Schedule",
      "Workspace settings",
    ]);
    expect(groups[0]!.items.find((item) => item.id === "terminal")).toMatchObject({
      shortcutActionId: "workspace-terminal-new",
      disabled: false,
      panelKind: "terminal",
    });
  });

  it("orders supporting panels for the explorer and adds its own panels there", () => {
    const { groups } = catalog({ purpose: "supporting", host: "explorer" });
    expect(ids(groups)).toEqual([
      "changes",
      "terminal",
      "diff",
      "files",
      "agent",
      "pull-request",
      "schedule",
      "settings",
    ]);
  });

  it("adds bot and notebook only with experimental features on", () => {
    h.experimentalFeatures.current = true;
    expect(ids(catalog().groups)).toEqual([
      "agent",
      "bot",
      "notebook",
      "terminal",
      "diff",
      "browser",
      "pull-request",
      "schedule",
      "settings",
    ]);
  });

  it.each(["menu", "panel"] as const)(
    "omits Bot from the %s until enabled in this workspace",
    (surface) => {
      h.experimentalFeatures.current = true;
      const items = ids(catalog({ surface }, launcher({ showBot: false })).groups);
      expect(items).not.toContain("bot");
      expect(items).toContain("settings");
    },
  );

  it("hides what the workspace cannot show and disables terminals when unavailable", () => {
    h.terminalProfiles.current = [profile("zsh")];
    const { groups } = catalog(
      { host: "explorer" },
      launcher({
        showChanges: false,
        showPullRequest: false,
        showBrowser: false,
        terminalDisabled: true,
      }),
    );

    expect(ids(groups)).toEqual(["agent", "terminal", "files", "schedule", "settings"]);
    expect(groups[0]!.items.find((item) => item.id === "terminal")!.disabled).toBe(true);
    expect(groups[1]!.items.map((item) => item.disabled)).toEqual([true]);
  });

  it("launches the chosen built-in into the requested destination", () => {
    const { groups, launcher: value } = catalog({ host: "explorer" });
    const item = (id: string) => groups[0]!.items.find((candidate) => candidate.id === id)!;

    item("agent").launch({ kind: "open", paneId: "pane-1" });
    item("files").launch({ kind: "replace", tabId: "tab-9" });

    expect(value.launch).toHaveBeenNthCalledWith(
      1,
      { kind: "agent" },
      { kind: "open", paneId: "pane-1" },
    );
    expect(value.launch).toHaveBeenNthCalledWith(
      2,
      { kind: "target", target: { kind: "files" } },
      { kind: "replace", tabId: "tab-9" },
    );
  });

  it("offers the host's terminal profiles with a shortcut to edit them", () => {
    const profiles = [
      profile("zsh", { icon: "terminal" }),
      profile("claude", { command: "claude" }),
    ];
    h.terminalProfiles.current = profiles;
    const { groups, launcher: value } = catalog({ serverId: "host a" });

    expect(groups[1]).toMatchObject({ id: "terminal-profiles", label: "Terminal profiles" });
    expect(groups[1]!.items).toMatchObject([
      {
        id: "terminal-profile:zsh",
        label: "Profile zsh",
        terminalIconKey: "terminal",
        panelKind: "terminal",
        disabled: false,
      },
      { id: "terminal-profile:claude", label: "Profile claude", terminalIconKey: "claude" },
    ]);

    groups[1]!.items[0]!.launch({ kind: "open" });
    expect(value.launch).toHaveBeenCalledExactlyOnceWith(
      { kind: "terminal", profile: expect.objectContaining({ id: "zsh", command: "zsh" }) },
      { kind: "open" },
    );

    expect(groups[1]!.accessory).toMatchObject({
      id: "edit-terminal-profiles",
      label: "Edit profiles",
    });
    groups[1]!.accessory!.run();
    expect(h.push).toHaveBeenCalledExactlyOnceWith("/settings/hosts/host%20a/terminals");
  });

  it("falls back to the built-in terminal profiles until the host config arrives", () => {
    h.terminalProfiles.current = null;
    const { groups } = catalog();
    expect(ids(groups, 1).slice(0, 2)).toEqual([
      "terminal-profile:claude",
      "terminal-profile:codex",
    ]);
  });

  it("drops singleton panels already open in the pane from its menu", () => {
    const withOpenFiles = catalog({
      host: "explorer",
      surface: "menu",
      panePanelKinds: ["files", "terminal", "schedule", "settings"],
    });
    expect(ids(withOpenFiles.groups)).toEqual(["terminal", "changes", "diff", "pull-request"]);
    cleanup();

    // The same pane's launcher panel still lists them: only menus de-duplicate.
    const panel = catalog({ host: "explorer", panePanelKinds: ["files", "schedule", "settings"] });
    expect(ids(panel.groups)).toContain("files");
    expect(ids(panel.groups)).toContain("schedule");
    expect(ids(panel.groups)).toContain("settings");
  });

  it("keeps agents and terminal profiles out of the explorer menu", () => {
    h.terminalProfiles.current = [profile("zsh")];
    const { groups } = catalog({ host: "explorer", surface: "menu" });

    expect(groups.map((group) => group.id)).toEqual(["tabs"]);
    expect(ids(groups)).not.toContain("agent");
    expect(ids(groups)).toContain("changes");
  });

  it("keeps terminal profiles in the main pane's menu", () => {
    h.terminalProfiles.current = [profile("zsh")];
    const { groups } = catalog({ surface: "menu" });
    expect(groups.map((group) => group.id)).toEqual(["tabs", "terminal-profiles"]);
  });
});
