import { expect, test as base } from "../support/fixtures";
import {
  chooseMcpAction,
  initialConfigs,
  mcpSwitch,
  openMcpServersSettings,
  startMcpServersSandbox,
  type McpServersSandbox,
} from "../support/helpers/mcp-servers";

const test = base.extend<{ mcp: McpServersSandbox }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright requires destructuring for fixture dependency discovery.
  mcp: async ({}, provide) => {
    const sandbox = await startMcpServersSandbox();
    try {
      await provide(sandbox);
    } finally {
      await sandbox.close();
    }
  },
});

test.describe("Host MCP servers", () => {
  test.describe.configure({ timeout: 120_000 });

  test("turns a server off, on again and copies it to another CLI", async ({ page, mcp }) => {
    await openMcpServersSettings(page, mcp);
    await expect(page.getByTestId("mcp-unreadable-antigravity")).toBeVisible();
    await page.getByTestId("mcp-server-docs").click();

    await mcpSwitch(page, "docs", "claude").click();
    await expect(mcpSwitch(page, "docs", "claude")).not.toBeChecked();
    expect(Object.keys(await mcp.readClaudeServers())).toEqual(["files"]);

    await mcpSwitch(page, "docs", "claude").click();
    await expect(mcpSwitch(page, "docs", "claude")).toBeChecked();
    expect((await mcp.readClaudeServers()).docs).toEqual({
      type: "http",
      url: "https://docs.example.com/mcp",
      headers: { Authorization: "Bearer docs-secret" },
    });

    await mcpSwitch(page, "docs", "opencode").click();
    await expect(mcpSwitch(page, "docs", "opencode")).toBeChecked();
    const opencode = await mcp.read("opencode");
    expect(opencode).toContain("// my theme");
    expect(opencode).toContain("https://docs.example.com/mcp");
    expect(opencode).toContain("Bearer docs-secret");
    expect(await mcp.read("antigravity")).toBe(initialConfigs.antigravity);
  });

  test("makes differing settings the same without showing a secret", async ({ page, mcp }) => {
    const received: string[] = [];
    page.on("websocket", (socket) =>
      socket.on("framereceived", ({ payload }) => received.push(payload.toString())),
    );
    await openMcpServersSettings(page, mcp);
    await page.getByTestId("mcp-server-files").click();
    await expect(page.getByTestId("mcp-differs")).toBeVisible();
    await expect(mcpSwitch(page, "files", "opencode")).toBeDisabled();
    await page.getByTestId("mcp-server-edit").click();
    await page.getByLabel("Command", { exact: true }).fill("bunx");
    await page.getByTestId("mcp-save").click();
    await expect(page.getByTestId("mcp-editor")).toBeHidden();

    expect((await mcp.readClaudeServers()).files).toEqual({
      type: "stdio",
      command: "bunx",
      args: ["files-mcp"],
      env: { TOKEN: "claude-secret" },
      timeout: 9000,
    });
    const codex = await mcp.read("codex");
    expect(codex).toContain("# my settings");
    expect(codex).toContain('command = "bunx"');
    expect(codex).toContain("enabled = false");
    expect(codex).toContain("startup_timeout_sec = 20");
    expect(codex).toContain("claude-secret");
    expect(codex).not.toContain("codex-secret");
    await expect(page.getByText("Settings differ between CLIs")).toBeHidden();

    // The definition and the saved result did cross the wire, so the absence below means something.
    expect(received.some((frame) => frame.includes('"TOKEN":null'))).toBe(true);
    expect(received.some((frame) => frame.includes('"endpoint":"bunx'))).toBe(true);
    expect(
      received.filter((frame) => /claude-secret|codex-secret|docs-secret/.test(frame)),
    ).toEqual([]);
  });

  test("adds a server and removes one from every CLI", async ({ page, mcp }) => {
    await openMcpServersSettings(page, mcp);
    await page.getByTestId("mcp-add").click();
    await page.getByLabel("Name", { exact: true }).fill("fresh");
    await page.getByLabel("Command", { exact: true }).fill("fresh-mcp");
    await page.getByTestId("mcp-target-codex").click();
    await page.getByTestId("mcp-save").click();
    await expect(page.getByTestId("mcp-server-fresh")).toBeVisible();
    expect(await mcp.read("codex")).toContain("[mcp_servers.fresh]");

    const confirmation = page.waitForEvent("dialog").then(async (dialog) => {
      expect(dialog.message()).toContain("files will be removed from: Codex, Claude");
      await dialog.accept();
    });
    await chooseMcpAction(page, "files", "remove");
    await confirmation;
    await expect(page.getByTestId("mcp-server-files")).toBeHidden();
    expect(Object.keys(await mcp.readClaudeServers())).toEqual(["docs"]);
    expect(await mcp.read("claude")).toContain('"numStartups": 7');
    const codex = await mcp.read("codex");
    expect(codex).not.toContain("mcp_servers.files");
    expect(codex).toContain('model = "gpt-5"');
  });
});
