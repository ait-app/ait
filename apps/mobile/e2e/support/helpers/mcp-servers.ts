import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { buildOpenProjectRoute } from "@/utils/host-routes";
import { gotoAppShell, openSettings } from "./app";
import { startIsolatedHostDaemon, type IsolatedHostDaemon } from "./isolated-host-daemon";
import {
  addDirectHostFromSettings,
  goBackInSettings,
  openCompactSettings,
  openHostSection,
  selectSettingsHost,
} from "./settings";

const FILES = {
  claude: ".claude.json",
  codex: ".codex/config.toml",
  opencode: ".config/opencode/opencode.jsonc",
  antigravity: ".gemini/config/mcp_config.json",
};

export type McpConfigFile = keyof typeof FILES;

/** `docs` is only in Claude Code; Claude Code and Codex disagree about `files`. */
export const initialConfigs: Record<McpConfigFile, string> = {
  claude: `{
  "numStartups": 7,
  "mcpServers": {
    "docs": {
      "type": "http",
      "url": "https://docs.example.com/mcp",
      "headers": { "Authorization": "Bearer docs-secret" }
    },
    "files": {
      "type": "stdio",
      "command": "npx",
      "args": ["files-mcp"],
      "env": { "TOKEN": "claude-secret" },
      "timeout": 9000
    }
  }
}
`,
  codex: `# my settings
model = "gpt-5"

[mcp_servers.files]
command = "uvx" # pinned
args = ["files-mcp"]
enabled = false
startup_timeout_sec = 20

[mcp_servers.files.env]
TOKEN = "codex-secret"
`,
  opencode: `{
  // my theme
  "theme": "system"
}
`,
  antigravity: `{ "mcpServers": { broken`,
};

export interface McpServersSandbox {
  daemon: IsolatedHostDaemon;
  read(file: McpConfigFile): Promise<string>;
  readClaudeServers(): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

/** A daemon whose home holds {@link initialConfigs}, never the developer's own files. */
export async function startMcpServersSandbox(): Promise<McpServersSandbox> {
  const home = await mkdtemp(path.join(os.tmpdir(), "ait-mcp-servers-e2e-"));
  for (const [name, contents] of Object.entries(initialConfigs)) {
    const file = path.join(home, FILES[name as McpConfigFile]);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents, "utf8");
  }
  const daemon = await startIsolatedHostDaemon(`mcp-servers-${randomUUID()}`, {
    environment: {
      NODE_ENV: "development",
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      CLAUDE_CONFIG_DIR: undefined,
      CODEX_HOME: undefined,
      PI_CODING_AGENT_DIR: undefined,
      MINIMAX_DATA_DIR: undefined,
      MAVIS_DATA_DIR: undefined,
    },
  });
  const read = (file: McpConfigFile) => readFile(path.join(home, FILES[file]), "utf8");
  return {
    daemon,
    read,
    readClaudeServers: async () =>
      (JSON.parse(await read("claude")) as { mcpServers: Record<string, unknown> }).mcpServers,
    close: async () => {
      await daemon.close().catch(() => undefined);
      await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

export async function openMcpServersSettings(
  page: Page,
  sandbox: McpServersSandbox,
  options: { compact?: boolean } = {},
): Promise<void> {
  await gotoAppShell(page);
  if (options.compact) await openCompactSettings(page, buildOpenProjectRoute());
  else await openSettings(page);
  await addDirectHostFromSettings(page, { host: "127.0.0.1", port: sandbox.daemon.port });
  if (options.compact) await goBackInSettings(page);
  await selectSettingsHost(page, sandbox.daemon.serverId);
  await openHostSection(page, sandbox.daemon.serverId, "mcp");
  await expect(page.getByTestId("mcp-server-docs")).toBeVisible();
}

export function mcpSwitch(page: Page, server: string, provider: string) {
  return page.getByTestId(`mcp-cell-${server}-${provider}`);
}

export async function chooseMcpAction(
  page: Page,
  server: string,
  action: "edit" | "remove",
): Promise<void> {
  await page.getByTestId(`mcp-menu-${server}`).click();
  await page.getByTestId(`mcp-${action}-${server}`).click();
}
