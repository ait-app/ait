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
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({
    action: "import",
    keys: ["b", "d"],
    scope: { mode: "manual", projectIds: [] },
  });
});

it("updates project exclusions without replacing stored secrets", async () => {
  const view = await mount([server]);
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

it("prefills a template and saves it for a specific project", async () => {
  const view = await mount();
  fireEvent.click(view.getByTestId("mcp-add"));
  fireEvent.click(view.getByText("Playwright"));
  expect(view.getByDisplayValue("npx")).toBeTruthy();
  fireEvent.click(view.getByText("Selected projects"));
  fireEvent.click(view.getByLabelText("Two"));
  host.manageMcpServers.mockResolvedValueOnce({ servers: [server] });
  fireEvent.click(view.getByText("Save"));
  await view.findByText("Edit");
  expect(host.manageMcpServers).toHaveBeenLastCalledWith({
    action: "save",
    name: "playwright",
    scope: { mode: "only", projectIds: ["p2"] },
    config: { type: "stdio", command: "npx", args: ["-y", "@playwright/mcp@latest"], env: {} },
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
