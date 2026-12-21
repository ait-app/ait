// @vitest-environment jsdom
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotView } from "@ait/protocol/bot/types";
import type { BotDirectory } from "@/bots/use-bot-directory";
import type { BotDirectoryRow } from "@/bots/bot-directory";
import { ALL_HOSTS_OPTION_ID } from "@/components/hosts/host-picker-constants";
import { i18n } from "@/i18n/i18next";
import { BotsScreen } from "./bots-screen";

const state = vi.hoisted(() => ({
  focused: true,
  experimentalFeatures: true,
  directory: {} as unknown,
  enabled: [] as boolean[],
  hosts: [
    { serverId: "host-a", label: "Host A" },
    { serverId: "host-b", label: "Host B" },
  ],
  navigate: vi.fn(),
}));

vi.mock("@react-navigation/native", () => ({ useIsFocused: () => state.focused }));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { experimentalFeatures: state.experimentalFeatures } }),
}));
vi.mock("@/bots/use-bot-directory", () => ({
  useBotDirectory: (enabled: boolean) => {
    state.enabled.push(enabled);
    return state.directory as BotDirectory;
  },
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: state.navigate,
}));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: () => null }));
vi.mock("@/workspace/open-in-new-window/menu-item", () => ({
  OpenWorkspaceInNewWindowMenuItem: () => null,
}));
vi.mock("@/components/provider-icons", () => ({ getProviderIcon: () => () => null }));
vi.mock("@/components/hosts/host-filter", () => ({
  HostFilter: ({
    selectedHost,
    onSelectHost,
  }: {
    selectedHost: string;
    onSelectHost: (serverId: string) => void;
  }) => (
    <select aria-label="Host" value={selectedHost} onChange={(e) => onSelectHost(e.target.value)}>
      <option value={ALL_HOSTS_OPTION_ID}>All hosts</option>
      <option value="host-a">Host A</option>
      <option value="host-b">Host B</option>
    </select>
  ),
}));

function row(
  workspaceId: string,
  overrides: Partial<BotDirectoryRow> & { state?: BotView["state"]; model?: string | null } = {},
): BotDirectoryRow {
  const { state: botState = { kind: "active" }, model = "gpt-5", ...rest } = overrides;
  return {
    serverId: "host-a",
    serverName: "Host A",
    workspaceId,
    name: `Workspace ${workspaceId}`,
    projectName: "ait",
    active: botState.kind === "active",
    bot: {
      workspaceId,
      execution: { provider: "codex", model, modeId: null, thinking: null },
      builtinChannelId: "00000000-0000-4000-8000-000000000000",
      state: botState,
      createdAt: "2026-11-01T00:00:00Z",
    },
    ...rest,
  };
}

function show(directory: Partial<Omit<BotDirectory, "hosts">> & { hosts?: typeof state.hosts }) {
  state.directory = {
    status: "loaded",
    rows: [],
    failed: 0,
    unreachable: 0,
    hosts: state.hosts,
    ...directory,
  };
}

function rowIds(view: ReturnType<typeof render>): string[] {
  return view.queryAllByTestId(/^bots-row-/).map((element) => element.dataset.testid!);
}

beforeEach(async () => {
  state.focused = true;
  state.experimentalFeatures = true;
  state.enabled.length = 0;
  show({});
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  state.navigate.mockClear();
});

describe("BotsScreen", () => {
  it("asks for no Bots while the page is not on screen", () => {
    state.focused = false;
    const view = render(<BotsScreen />);

    expect(state.enabled).toEqual([]);
    expect(view.queryByTestId("bots-list")).toBeNull();
  });

  it("points to the setting instead of listing Bots while experimental features are off", () => {
    state.experimentalFeatures = false;
    show({ rows: [row("w1")] });
    const view = render(<BotsScreen />);

    expect(
      view.getByText("Enable Experimental features in Settings → About to use Bots."),
    ).toBeTruthy();
    expect(state.enabled.every((enabled) => enabled === false)).toBe(true);
    expect(rowIds(view)).toEqual([]);
  });

  it("shows a spinner instead of the empty message while Bots are still being read", () => {
    show({ status: "loading" });
    const view = render(<BotsScreen />);

    expect(view.getByTestId("bots-loading")).toBeTruthy();
    expect(view.queryByTestId("bots-empty")).toBeNull();
  });

  it("says so when no workspace has a Bot", () => {
    const view = render(<BotsScreen />);

    expect(view.getByTestId("bots-empty").textContent).toContain("No Bots yet");
  });

  it("lists each Bot with its workspace, project, host, model and state", () => {
    show({
      rows: [
        row("w1"),
        row("w2", {
          serverId: "host-b",
          serverName: "Host B",
          model: null,
          state: { kind: "paused", reason: "user" },
        }),
        row("w3", { state: { kind: "paused", reason: "directory_missing" } }),
      ],
    });
    const view = render(<BotsScreen />);

    expect(rowIds(view)).toEqual([
      "bots-row-host-a:w1",
      "bots-row-host-b:w2",
      "bots-row-host-a:w3",
    ]);
    const active = view.getByTestId("bots-row-host-a:w1").textContent;
    expect(active).toContain("Workspace w1");
    expect(active).toContain("ait · Host A · gpt-5");
    expect(active).toContain("Active");
    const paused = view.getByTestId("bots-row-host-b:w2").textContent;
    expect(paused).toContain("ait · Host B · Provider default");
    expect(paused).toContain("Paused");
    expect(view.getByTestId("bots-row-host-a:w3").textContent).toContain("Directory missing");
  });

  it("opens the workspace on its Bot tab when a row is pressed", () => {
    show({ rows: [row("w1")] });
    const view = render(<BotsScreen />);

    fireEvent.click(view.getByTestId("bots-row-host-a:w1"));
    expect(state.navigate).toHaveBeenCalledWith({
      serverId: "host-a",
      workspaceId: "w1",
      target: { kind: "bot" },
    });
  });

  it("opens settings for a paused Bot", () => {
    show({ rows: [row("w1", { state: { kind: "paused", reason: "user" } })] });
    const view = render(<BotsScreen />);
    fireEvent.click(view.getByTestId("bots-row-host-a:w1"));
    expect(state.navigate).toHaveBeenCalledWith({
      serverId: "host-a",
      workspaceId: "w1",
      target: { kind: "settings", botFocusRequestId: expect.any(Number) },
    });
  });

  it("opens the row's workspace, chat or settings from its right-click menu", async () => {
    show({ rows: [row("w1")] });
    const view = render(<BotsScreen />);

    fireEvent.contextMenu(view.getByTestId("bots-row-host-a:w1"));
    await view.findByTestId("bots-context-menu-host-a:w1");
    expect(view.getByTestId("bots-menu-host-a:w1-open-chat").textContent).toContain(
      "Open Bot chat",
    );
    fireEvent.click(view.getByTestId("bots-menu-host-a:w1-open-workspace"));
    expect(state.navigate).toHaveBeenCalledWith({ serverId: "host-a", workspaceId: "w1" });
  });

  it("leaves the chat out of a paused Bot's menu", async () => {
    show({ rows: [row("w1", { state: { kind: "paused", reason: "user" } })] });
    const view = render(<BotsScreen />);

    fireEvent.contextMenu(view.getByTestId("bots-row-host-a:w1"));
    await view.findByTestId("bots-context-menu-host-a:w1");
    expect(view.queryByTestId("bots-menu-host-a:w1-open-chat")).toBeNull();
    fireEvent.click(view.getByTestId("bots-menu-host-a:w1-settings"));
    expect(state.navigate).toHaveBeenCalledWith({
      serverId: "host-a",
      workspaceId: "w1",
      target: { kind: "settings", botFocusRequestId: expect.any(Number) },
    });
  });

  it("opens the Bot from anywhere on its row, the state badge included", () => {
    show({ rows: [row("w1")] });
    const view = render(<BotsScreen />);

    fireEvent.click(within(view.getByTestId("bots-row-host-a:w1")).getByText("Active"));
    expect(state.navigate).toHaveBeenCalledTimes(1);
  });

  it("narrows the list to the chosen host and leaves the host name out of its rows", () => {
    show({ rows: [row("w1"), row("w2", { serverId: "host-b", serverName: "Host B" })] });
    const view = render(<BotsScreen />);

    fireEvent.change(view.getByRole("combobox", { name: "Host" }), { target: { value: "host-b" } });
    expect(rowIds(view)).toEqual(["bots-row-host-b:w2"]);
    expect(view.getByTestId("bots-row-host-b:w2").textContent).toContain("ait · gpt-5");
  });

  it("offers no host filter when only one host can have Bots", () => {
    show({ rows: [row("w1")], hosts: state.hosts.slice(0, 1) });
    const view = render(<BotsScreen />);

    expect(view.queryByRole("combobox", { name: "Host" })).toBeNull();
    expect(view.getByTestId("bots-row-host-a:w1").textContent).toContain("ait · gpt-5");
  });

  it("says a host is unreachable instead of claiming there are no Bots", () => {
    show({ unreachable: 1 });
    const view = render(<BotsScreen />);

    expect(view.queryByTestId("bots-empty")).toBeNull();
    expect(view.getByTestId("bots-unreachable").textContent).toContain("1");
  });

  it("notes an unreachable host under the Bots it can still list", () => {
    show({ rows: [row("w1")], unreachable: 2 });
    const view = render(<BotsScreen />);

    expect(rowIds(view)).toEqual(["bots-row-host-a:w1"]);
    expect(view.getByTestId("bots-unreachable").textContent).toContain("2");
  });

  it("reports workspaces whose Bot could not be read next to the ones that could", () => {
    show({ rows: [row("w1")], failed: 2 });
    const view = render(<BotsScreen />);

    expect(rowIds(view)).toEqual(["bots-row-host-a:w1"]);
    expect(view.getByTestId("bots-failed").textContent).toContain("2");
  });
});
