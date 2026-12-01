// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { SessionsScreen } from "./sessions-screen";

const history = vi.hoisted(() => ({
  agents: [] as { id: string; title: string }[],
  hasMore: false,
  isInitialLoad: false,
  isLoadingMore: false,
  isError: true,
  isSearchSupported: false,
  isSearchTruncated: false,
  loadMore: vi.fn(),
  refreshAll: vi.fn(async () => {}),
}));
const env = vi.hoisted(() => ({
  focused: true,
  hosts: [{ serverId: "offline", label: "Offline Host" }] as { serverId: string; label: string }[],
  historyOptions: [] as { serverId: string | null; search: string }[],
  navigate: vi.fn(),
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => env.focused }));
vi.mock("expo-router", () => ({ router: { navigate: env.navigate } }));
vi.mock("@/hooks/use-debounced-value", () => ({ useDebouncedValue: <T,>(value: T) => value }));
vi.mock("@/hooks/use-agent-history", () => ({
  useAgentHistory: (options: { serverId: string | null; search: string }) => {
    env.historyOptions.push(options);
    return history;
  },
}));
vi.mock("@/components/ui/search-field", () => ({
  SearchField: ({
    value,
    onChangeText,
    testID,
  }: {
    value: string;
    onChangeText: (text: string) => void;
    testID: string;
  }) => (
    <input
      data-testid={testID}
      value={value}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("@/components/use-import-session", () => ({
  useImportSession: () => ({ open: vi.fn(), sheet: null }),
}));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => env.hosts }));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: () => null }));
vi.mock("@/components/hosts/host-filter", () => ({
  HostFilter: ({
    hosts,
    onSelectHost,
    hostOptionTestID,
  }: {
    hosts: { serverId: string; label: string }[];
    onSelectHost: (serverId: string) => void;
    hostOptionTestID: (serverId: string) => string;
  }) => (
    <div>
      {hosts.map((host) => (
        <button
          key={host.serverId}
          data-testid={hostOptionTestID(host.serverId)}
          onClick={() => onSelectHost(host.serverId)}
        >
          {host.label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("@/components/agent-list", () => ({
  AgentList: ({
    agents,
    listFooterComponent,
    search,
  }: {
    agents: typeof history.agents;
    listFooterComponent: React.ReactNode;
    search?: string;
  }) => (
    <div data-testid="agent-list" data-search={search ?? ""}>
      {agents.map((agent) => (
        <div key={agent.id}>{agent.title}</div>
      ))}
      {listFooterComponent}
    </div>
  ),
}));

beforeEach(async () => {
  history.agents = [];
  history.isError = true;
  history.hasMore = false;
  history.isInitialLoad = false;
  history.isLoadingMore = false;
  history.isSearchSupported = false;
  history.isSearchTruncated = false;
  history.loadMore.mockClear();
  env.focused = true;
  env.hosts = [{ serverId: "offline", label: "Offline Host" }];
  env.historyOptions = [];
  env.navigate.mockClear();
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

it("shows the ordinary empty history when hosts are offline or requests fail", () => {
  const view = render(<SessionsScreen />);
  expect(view.getByTestId("sessions-empty")).toBeTruthy();
  expect(view.queryByTestId("sessions-host-errors")).toBeNull();
  expect(view.queryByText("Unable to load sessions")).toBeNull();
  // Failed hosts are cached as an empty page, so the empty state must still allow a retry.
  history.refreshAll.mockClear();
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  expect(history.refreshAll).toHaveBeenCalledTimes(1);
});

it("keeps readable history without showing unavailable host banners", () => {
  history.agents = [{ id: "readable", title: "Available history" }];
  history.isError = false;
  const view = render(<SessionsScreen />);
  expect(view.getByText("Available history")).toBeTruthy();
  expect(view.queryByTestId("sessions-host-errors")).toBeNull();
});

it("renders nothing but its container while the tab is not focused", () => {
  env.focused = false;
  const view = render(<SessionsScreen />);
  expect(view.queryByTestId("sessions-empty")).toBeNull();
  expect(env.historyOptions).toHaveLength(0);
});

it("goes back to opening a project from the empty history", () => {
  const view = render(<SessionsScreen />);
  fireEvent.click(view.getByRole("button", { name: "Back" }));
  expect(env.navigate).toHaveBeenCalledWith("/open-project");
});

it("filters by host and falls back to all hosts when the host disappears", () => {
  env.hosts = [
    { serverId: "alpha", label: "Alpha" },
    { serverId: "beta", label: "Beta" },
  ];
  const view = render(<SessionsScreen />);
  fireEvent.click(view.getByTestId("sessions-host-filter-item-beta"));
  expect(env.historyOptions.at(-1)).toEqual({ serverId: "beta", search: "" });
  expect(view.getByText(i18n.t("sessions.emptyForHost"))).toBeTruthy();

  env.hosts = [{ serverId: "alpha", label: "Alpha" }];
  view.rerender(<SessionsScreen />);
  expect(env.historyOptions.at(-1)).toEqual({ serverId: null, search: "" });
});

it("searches history and clears the query from the no-match state", () => {
  history.isSearchSupported = true;
  const view = render(<SessionsScreen />);
  fireEvent.change(view.getByTestId("sessions-search-input"), { target: { value: " fix " } });
  expect(env.historyOptions.at(-1)).toEqual({ serverId: null, search: "fix" });
  expect(view.getByText(i18n.t("sessions.noMatches"))).toBeTruthy();

  fireEvent.click(view.getByRole("button", { name: i18n.t("sessions.actions.clearSearch") }));
  expect((view.getByTestId("sessions-search-input") as HTMLInputElement).value).toBe("");
  expect(view.getByText(i18n.t("sessions.empty"))).toBeTruthy();
});

it("passes the active search to the list and warns about truncated matches", () => {
  history.agents = [{ id: "a", title: "Fix the bug" }];
  history.isSearchSupported = true;
  history.isSearchTruncated = true;
  const view = render(<SessionsScreen />);
  fireEvent.change(view.getByTestId("sessions-search-input"), { target: { value: "bug" } });
  expect(view.getByTestId("agent-list").getAttribute("data-search")).toBe("bug");
  expect(view.getByText(i18n.t("sessions.tooManyMatches"))).toBeTruthy();
});

it("loads more history from the list footer", () => {
  history.agents = [{ id: "a", title: "First" }];
  history.hasMore = true;
  const view = render(<SessionsScreen />);
  fireEvent.click(view.getByRole("button", { name: i18n.t("sessions.actions.loadMore") }));
  expect(history.loadMore).toHaveBeenCalledTimes(1);
});
