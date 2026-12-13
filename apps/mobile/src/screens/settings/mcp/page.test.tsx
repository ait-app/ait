/** @vitest-environment jsdom */
import type { ManagedMcpServer } from "@ait/protocol/messages";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mcpServersQueryKey } from "@/hooks/use-mcp-servers";
import { i18n } from "@/i18n/i18next";
import { McpServersPage } from "./page";
import { ProjectMcpServers } from "./project";

const host = vi.hoisted(() => ({ manageMcpServers: vi.fn(), confirm: vi.fn() }));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => host,
  useHostRuntimeIsConnected: () => true,
  isSharedResourceServerId: () => false,
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: host.confirm }));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
  }: {
    value: boolean;
    onValueChange: (value: boolean) => void;
    disabled?: boolean;
    accessibilityLabel: string;
  }) => (
    <button
      role="switch"
      aria-checked={value}
      disabled={disabled}
      aria-label={accessibilityLabel}
      onClick={() => onValueChange(!value)}
    />
  ),
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    hostErrors: [],
    isLoading: false,
    projects: [
      {
        hosts: [
          { projectId: "p1", serverId: "remote", projectName: "One", repoRoot: "/one" },
          { projectId: "p2", serverId: "remote", projectName: "Two", repoRoot: "/two" },
          { projectId: "p3", serverId: "other", projectName: "Other", repoRoot: "/other" },
        ],
      },
    ],
  }),
}));

const server: ManagedMcpServer = {
  id: "saved",
  name: "tools",
  type: "stdio",
  endpoint: "npx",
  secretKeys: ["DEMO"],
  scope: { mode: "manual", projectIds: [] },
  providers: ["claude", "codex"],
};

async function mount(servers: ManagedMcpServer[] = []) {
  const client = new QueryClient();
  host.manageMcpServers.mockResolvedValueOnce({ servers });
  const view = render(
    <QueryClientProvider client={client}>
      <McpServersPage serverId="remote" />
    </QueryClientProvider>,
  );
  await view.findByTestId("mcp-scan");
  return { ...view, client };
}

beforeEach(async () => {
  host.manageMcpServers.mockReset();
  host.confirm.mockReset();
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

it("filters the marketplace, preserves search on back and resets both filters", async () => {
  const view = await mount();
  expect(view.getByTestId("mcp-plugin-github")).toBeTruthy();
  fireEvent.click(view.getByTestId("mcp-category-browser"));
  expect(view.queryByTestId("mcp-plugin-github")).toBeNull();
  fireEvent.change(view.getByTestId("mcp-market-search"), { target: { value: "pLaYwRiGhT" } });
  fireEvent.click(view.getByTestId("mcp-plugin-playwright"));
  fireEvent.click(view.getByTestId("mcp-market-back"));
  expect(view.getByTestId("mcp-market-search")).toHaveProperty("value", "pLaYwRiGhT");
  fireEvent.change(view.getByTestId("mcp-market-search"), { target: { value: "github" } });
  expect(view.getByText("No matching plugins")).toBeTruthy();
  fireEvent.click(view.getByTestId("mcp-market-reset"));
  expect(view.getByTestId("mcp-market-search")).toHaveProperty("value", "");
  expect(view.getByTestId("mcp-plugin-github")).toBeTruthy();
  expect(view.getByTestId("mcp-plugin-playwright")).toBeTruthy();
  fireEvent.change(view.getByTestId("mcp-market-search"), { target: { value: "upstash" } });
  expect(view.getByTestId("mcp-plugin-context7")).toBeTruthy();
  expect(view.queryByTestId("mcp-plugin-playwright")).toBeNull();
  expect(host.manageMcpServers).toHaveBeenCalledExactlyOnceWith({ action: "list" });
});

it("imports only checked candidates, choosing one source per name and preserving the local inventory", async () => {
  const view = await mount([server]);
  const candidate = {
    name: "docs",
    type: "http",
    endpoint: "example.org",
    secretKeys: ["Authorization"],
    providers: ["codex"],
    conflict: false,
  };
  host.manageMcpServers.mockResolvedValueOnce({
    servers: [server],
    candidates: [
      { ...candidate, key: "a", source: "opencode" },
      { ...candidate, key: "b", source: "codex" },
      { ...candidate, key: "c", source: "claude", name: "tools", conflict: true },
      { ...candidate, key: "d", source: "claude", name: "search" },
    ],
    issues: ["Unsupported transport"],
  });
  fireEvent.click(view.getByTestId("mcp-scan"));
  await view.findByText("Unsupported transport");
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({ action: "scan" });
  expect(view.client.getQueryData(mcpServersQueryKey("remote"))).toEqual({ servers: [server] });
  const one = view.getByLabelText("opencode docs");
  fireEvent.click(one);
  fireEvent.click(view.getByLabelText("codex docs"));
  fireEvent.click(view.getByLabelText("claude tools"));
  fireEvent.click(view.getByLabelText("claude search"));
  expect(one.getAttribute("aria-checked")).toBe("false");
  expect(view.getByText("This name is already in use.")).toBeTruthy();
  host.manageMcpServers.mockResolvedValueOnce({
    servers: [server, { ...server, id: "new", name: "imported" }],
  });
  fireEvent.click(view.getByText("Import (2)"));
  await view.findByText("imported");
  expect(view.getAllByText("Edit")).toHaveLength(2);
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({
    action: "import",
    keys: ["b", "d"],
    scope: { mode: "manual", projectIds: [] },
  });
});

it("updates project exclusions without replacing stored secrets", async () => {
  const view = await mount([server]);
  fireEvent.click(view.getByTestId("mcp-installed"));
  fireEvent.click(view.getByText("Edit"));
  expect(view.getByText(/DEMO ••••/)).toBeTruthy();
  fireEvent.click(view.getByText("All projects"));
  expect(view.queryByText("Other")).toBeNull();
  fireEvent.click(view.getByLabelText("One"));
  host.manageMcpServers.mockResolvedValueOnce({ servers: [server] });
  fireEvent.click(view.getByText("Save"));
  await view.findByText("Edit");
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({
    action: "save",
    id: "saved",
    name: "tools",
    scope: { mode: "all", projectIds: ["p1"] },
  });
});

it("installs Playwright with only the selected host project enabled", async () => {
  const view = await mount();
  fireEvent.click(view.getByTestId("mcp-plugin-playwright"));
  expect(view.queryByTestId("mcp-plugin-credential")).toBeNull();
  fireEvent.click(view.getByText("Selected projects"));
  fireEvent.click(view.getByLabelText("Two"));
  const scope = { mode: "only", projectIds: ["p2"] };
  host.manageMcpServers.mockResolvedValueOnce({
    servers: [{ ...server, name: "playwright", pluginId: "playwright", scope, secretKeys: [] }],
  });
  fireEvent.click(view.getByTestId("mcp-install"));
  await view.findByText("Edit");
  expect(view.getByText("Added Playwright to this host")).toBeTruthy();
  expect(view.queryByText("Claude Code, Codex")).toBeNull();
  fireEvent.click(view.getByText("Supported providers (2)"));
  expect(view.getByText("Claude Code, Codex")).toBeTruthy();
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({
    action: "save",
    pluginId: "playwright",
    name: "playwright",
    scope,
    config: { type: "stdio", command: "npx", args: ["-y", "@playwright/mcp@latest"] },
  });
});

it("requires a masked GitHub token and avoids replacing a similarly named custom server", async () => {
  const custom = { ...server, name: "GitHub" };
  const view = await mount([custom]);
  fireEvent.click(view.getByTestId("mcp-plugin-github"));
  const name = view.getByTestId("mcp-plugin-name");
  const credential = view.getByTestId("mcp-plugin-credential");
  expect(name).toHaveProperty("value", "github-2");
  expect(view.getByText(/Use a new name to keep both configurations/)).toBeTruthy();
  expect(credential).toHaveProperty("type", "password");
  fireEvent.click(view.getByTestId("mcp-install"));
  expect(host.manageMcpServers).toHaveBeenCalledOnce();
  fireEvent.change(credential, { target: { value: "fixture" } });
  fireEvent.change(name, { target: { value: "github" } });
  fireEvent.click(view.getByTestId("mcp-install"));
  expect(host.manageMcpServers).toHaveBeenCalledOnce();
  fireEvent.change(name, { target: { value: "github-2" } });
  const installed = {
    ...server,
    id: "new",
    name: "github-2",
    pluginId: "github",
    type: "http",
    endpoint: "api.githubcopilot.com",
    secretKeys: ["Authorization"],
  };
  host.manageMcpServers.mockResolvedValueOnce({ servers: [custom, installed] });
  fireEvent.click(view.getByTestId("mcp-install"));
  expect(await view.findAllByText("Edit")).toHaveLength(2);
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({
    action: "save",
    pluginId: "github",
    name: "github-2",
    scope: { mode: "manual", projectIds: [] },
    config: {
      type: "http",
      url: "https://api.githubcopilot.com/mcp/",
      headers: { Authorization: "Bearer fixture" },
    },
  });
  expect(view.client.getQueryData(mcpServersQueryKey("remote"))).toEqual({
    servers: [custom, installed],
  });
  expect(view.queryByDisplayValue("fixture")).toBeNull();
});

it("discards an unfinished token before installing Context7 without its optional key", async () => {
  const view = await mount();
  fireEvent.click(view.getByTestId("mcp-plugin-github"));
  fireEvent.change(view.getByTestId("mcp-plugin-credential"), { target: { value: "fixture" } });
  fireEvent.click(view.getByTestId("mcp-market-back"));
  fireEvent.click(view.getByTestId("mcp-plugin-context7"));
  expect(view.getByTestId("mcp-plugin-credential")).toHaveProperty("value", "");
  host.manageMcpServers.mockResolvedValueOnce({
    servers: [
      {
        ...server,
        name: "context7",
        pluginId: "context7",
        type: "http",
        endpoint: "mcp.context7.com",
        secretKeys: [],
      },
    ],
  });
  fireEvent.click(view.getByTestId("mcp-install"));
  await view.findByText("Edit");
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({
    action: "save",
    pluginId: "context7",
    name: "context7",
    scope: { mode: "manual", projectIds: [] },
    config: { type: "http", url: "https://mcp.context7.com/mcp" },
  });
});

it("opens the editor for a renamed plugin when selected from the marketplace", async () => {
  const view = await mount([{ ...server, name: "renamed", pluginId: "playwright" }]);
  fireEvent.click(view.getByTestId("mcp-plugin-playwright"));
  expect(view.getByDisplayValue("renamed")).toBeTruthy();
  expect(view.getByLabelText("Replace connection")).toBeTruthy();
  expect(view.queryByTestId("mcp-install")).toBeNull();
  expect(host.manageMcpServers).toHaveBeenCalledOnce();
});

it("keeps local credentials in the environment and allows retry after a failed installation", async () => {
  const view = await mount();
  fireEvent.click(view.getByTestId("mcp-plugin-sentry"));
  const credential = view.getByTestId("mcp-plugin-credential");
  expect(credential).toHaveProperty("type", "password");
  fireEvent.change(credential, { target: { value: "fixture" } });
  host.manageMcpServers.mockRejectedValueOnce(new Error("Installation failed"));
  fireEvent.click(view.getByTestId("mcp-install"));
  await view.findByText("Installation failed");
  expect(view.client.getQueryData(mcpServersQueryKey("remote"))).toEqual({ servers: [] });
  host.manageMcpServers.mockResolvedValueOnce({
    servers: [{ ...server, name: "sentry", pluginId: "sentry", secretKeys: ["SENTRY_AUTH_TOKEN"] }],
  });
  fireEvent.click(view.getByTestId("mcp-install"));
  await view.findByText("Edit");
  expect(view.queryByText("Installation failed")).toBeNull();
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({
    action: "save",
    pluginId: "sentry",
    name: "sentry",
    scope: { mode: "manual", projectIds: [] },
    config: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@sentry/mcp-server@latest"],
      env: { SENTRY_AUTH_TOKEN: "fixture" },
    },
  });
});

it("keeps pasted credentials masked and out of the query cache", async () => {
  const view = await mount();
  fireEvent.click(view.getByTestId("mcp-add"));
  fireEvent.change(view.getByLabelText(/Paste a URL/), {
    target: {
      value: '{"mcpServers":{"custom":{"url":"https://example.org","headers":{"X":"fixture"}}}}',
    },
  });
  fireEvent.click(view.getByText("Fill details"));
  expect(view.getByDisplayValue("fixture").getAttribute("type")).toBe("password");
  host.manageMcpServers.mockResolvedValueOnce({ servers: [server] });
  fireEvent.click(view.getByText("Save"));
  await view.findByText("Edit");
  expect(JSON.stringify(view.client.getQueryData(mcpServersQueryKey("remote")))).not.toContain(
    "fixture",
  );
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({
    action: "save",
    name: "custom",
    scope: { mode: "manual", projectIds: [] },
    config: { type: "http", url: "https://example.org", headers: { X: "fixture" } },
  });
});

it("confirms running local tests and handles removal", async () => {
  const view = await mount([server]);
  fireEvent.click(view.getByTestId("mcp-installed"));
  host.confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
  host.manageMcpServers.mockResolvedValueOnce({ servers: [server], toolCount: 7 });
  fireEvent.click(view.getByText("Test connection"));
  await waitFor(() => expect(host.confirm).toHaveBeenCalledOnce());
  expect(host.manageMcpServers).toHaveBeenCalledOnce();
  fireEvent.click(view.getByText("Test connection"));
  await view.findByText(/Tools found 7/);
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({ action: "test", id: "saved" });
  fireEvent.click(view.getByText("Edit"));
  host.manageMcpServers.mockResolvedValueOnce({ servers: [] });
  fireEvent.click(view.getByText("Remove"));
  await view.findByText(/No MCP servers/);
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({ action: "remove", id: "saved" });
  fireEvent.click(view.getByTestId("mcp-discover"));
  expect(view.getByTestId("mcp-plugin-github")).toBeTruthy();
});

it.each([
  ["manual", [], "only", ["p1"]],
  ["only", ["p1"], "manual", []],
  ["only", ["p1", "p2"], "only", ["p2"]],
  ["all", ["p2"], "all", ["p2", "p1"]],
  ["all", ["p1", "p2"], "all", ["p2"]],
] as const)(
  "updates %s scope for one project, preserving all other projects",
  async (mode, projectIds, nextMode, nextIds) => {
    const client = new QueryClient();
    const scope = { mode: nextMode, projectIds: nextIds };
    host.manageMcpServers
      .mockResolvedValueOnce({ servers: [{ ...server, scope: { mode, projectIds } }] })
      .mockResolvedValueOnce({ servers: [{ ...server, scope }] });
    const view = render(
      <QueryClientProvider client={client}>
        <ProjectMcpServers serverId="remote" projectId="p1" />
      </QueryClientProvider>,
    );
    fireEvent.click(await view.findByLabelText("tools"));
    await waitFor(() =>
      expect(client.getQueryData(mcpServersQueryKey("remote"))).toEqual({
        servers: [{ ...server, scope }],
      }),
    );
    expect(host.manageMcpServers).toHaveBeenLastCalledWith({
      action: "save",
      id: server.id,
      name: server.name,
      scope,
    });
  },
);

it("selects all non-conflicting CLI definitions and keeps selections if import fails", async () => {
  const view = await mount([server]);
  const item = {
    name: "one",
    source: "opencode",
    type: "stdio",
    endpoint: "uvx",
    secretKeys: [],
    providers: [],
    conflict: false,
  };
  host.manageMcpServers.mockResolvedValueOnce({
    servers: [server],
    candidates: [
      { ...item, key: "first" },
      { ...item, key: "second", name: "two", source: "claude", providers: ["codex"] },
      {
        ...item,
        key: "third",
        name: "tools",
        source: "codex",
        conflict: true,
        providers: ["codex"],
      },
    ],
  });
  fireEvent.click(view.getByTestId("mcp-scan"));
  fireEvent.click(await view.findByText("Select all"));
  expect(view.getByText(/No compatible provider/)).toBeTruthy();
  host.manageMcpServers.mockRejectedValueOnce(new Error("Scan expired"));
  fireEvent.click(view.getByText("Import (2)"));
  await view.findByText("Scan expired");
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({
    action: "import",
    keys: ["first", "second"],
    scope: { mode: "manual", projectIds: [] },
  });
  expect(view.getByLabelText("claude two").getAttribute("aria-checked")).toBe("true");
  fireEvent.click(view.getByText("Cancel"));
  expect(view.queryByText("Scan expired")).toBeNull();
});

const github = { ...server, id: "gh", name: "github", pluginId: "github", type: "http" } as const;

function openManage(view: Awaited<ReturnType<typeof mount>>, plugin: string) {
  fireEvent.click(view.getByTestId(`mcp-plugin-${plugin}`));
}

it("rotates a marketplace credential while keeping the plugin association", async () => {
  const view = await mount([github]);
  openManage(view, "github");
  const field = view.getByTestId("mcp-plugin-credential");
  expect(view.getByLabelText("Access token")).toBe(field);
  expect(field).toHaveProperty("type", "password");
  expect(view.getByText("Leave blank to keep the current credential.")).toBeTruthy();
  fireEvent.change(field, { target: { value: "fixture" } });
  host.manageMcpServers.mockResolvedValueOnce({ servers: [github] });
  fireEvent.click(view.getByText("Save"));
  await view.findByText("Edit");
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({
    action: "save",
    id: "gh",
    name: "github",
    scope: github.scope,
    pluginId: "github",
    config: {
      type: "http",
      url: "https://api.githubcopilot.com/mcp/",
      headers: { Authorization: "Bearer fixture" },
    },
  });
});

it("rotates a stdio plugin credential through its environment key", async () => {
  const sentry = { ...server, id: "se", name: "sentry", pluginId: "sentry" };
  const view = await mount([sentry]);
  openManage(view, "sentry");
  fireEvent.change(view.getByTestId("mcp-plugin-credential"), { target: { value: "fixture" } });
  host.manageMcpServers.mockResolvedValueOnce({ servers: [sentry] });
  fireEvent.click(view.getByText("Save"));
  await view.findByText("Edit");
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({
    action: "save",
    id: "se",
    name: "sentry",
    scope: sentry.scope,
    pluginId: "sentry",
    config: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@sentry/mcp-server@latest"],
      env: { SENTRY_AUTH_TOKEN: "fixture" },
    },
  });
});

it.each([false, true])(
  "sends neither plugin nor config when the credential is blank (replace toggled: %s)",
  async (toggled) => {
    const view = await mount([github]);
    openManage(view, "github");
    if (toggled) {
      // A value typed before replacing and restoring the connection is no longer shown.
      fireEvent.change(view.getByTestId("mcp-plugin-credential"), { target: { value: "stale" } });
      fireEvent.click(view.getByLabelText("Replace connection"));
      fireEvent.click(view.getByLabelText("Replace connection"));
      expect(view.getByTestId("mcp-plugin-credential")).toHaveProperty("value", "");
    }
    host.manageMcpServers.mockResolvedValueOnce({ servers: [github] });
    fireEvent.click(view.getByText("Save"));
    await view.findByText("Edit");
    expect(host.manageMcpServers).toHaveBeenLastCalledWith({
      action: "save",
      id: "gh",
      name: "github",
      scope: github.scope,
    });
  },
);

it("shows the credential field only without replacement and for plugins with a credential", async () => {
  const view = await mount([github, { ...server, id: "pw", name: "pw", pluginId: "playwright" }]);
  openManage(view, "github");
  fireEvent.click(view.getByLabelText("Replace connection"));
  expect(view.queryByTestId("mcp-plugin-credential")).toBeNull();
  fireEvent.click(view.getByLabelText("Replace connection"));
  expect(view.getByTestId("mcp-plugin-credential")).toBeTruthy();
  fireEvent.click(view.getByText("Cancel"));
  fireEvent.click(view.getByTestId("mcp-plugin-playwright"));
  expect(view.queryByTestId("mcp-plugin-credential")).toBeNull();
});
