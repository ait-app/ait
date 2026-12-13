import type { ManagedMcpConfig } from "@ait/protocol/messages";

export const categories = ["all", "developer", "browser", "knowledge", "productivity"] as const;
export type Category = (typeof categories)[number];

interface PluginDefinition {
  id: string;
  name: string;
  label: string;
  publisher: string;
  category: Exclude<Category, "all">;
  docs: string;
  config: ManagedMcpConfig;
  credential?: { key: string; optional?: boolean };
}

const reference = "https://github.com/modelcontextprotocol/servers/tree/main/src";

// Browsing the built-in catalog has no network side effects. Only install writes to the host.
const definitions = [
  {
    id: "github",
    name: "github",
    label: "GitHub",
    publisher: "GitHub",
    category: "developer",
    docs: "https://github.com/github/github-mcp-server",
    config: { type: "http", url: "https://api.githubcopilot.com/mcp/" },
    credential: { key: "Authorization" },
  },
  {
    id: "context7",
    name: "context7",
    label: "Context7",
    publisher: "Upstash",
    category: "knowledge",
    docs: "https://github.com/upstash/context7",
    config: { type: "http", url: "https://mcp.context7.com/mcp" },
    credential: { key: "Authorization", optional: true },
  },
  {
    id: "playwright",
    name: "playwright",
    label: "Playwright",
    publisher: "Microsoft",
    category: "browser",
    docs: "https://github.com/microsoft/playwright-mcp",
    config: { type: "stdio", command: "npx", args: ["-y", "@playwright/mcp@latest"] },
  },
  {
    id: "figma",
    name: "figma",
    label: "Figma",
    publisher: "Figma",
    category: "productivity",
    docs: "https://developers.figma.com/docs/figma-mcp-server/local-server-installation/",
    config: { type: "http", url: "http://127.0.0.1:3845/mcp" },
  },
  {
    id: "sentry",
    name: "sentry",
    label: "Sentry",
    publisher: "Sentry",
    category: "developer",
    docs: "https://github.com/mcp/getsentry/sentry-mcp",
    config: { type: "stdio", command: "npx", args: ["-y", "@sentry/mcp-server@latest"] },
    credential: { key: "SENTRY_AUTH_TOKEN" },
  },
  {
    id: "chrome",
    name: "chrome-devtools",
    label: "Chrome DevTools",
    publisher: "Google",
    category: "browser",
    docs: "https://github.com/ChromeDevTools/chrome-devtools-mcp",
    config: {
      type: "stdio",
      command: "npx",
      args: ["-y", "chrome-devtools-mcp@latest", "--no-usage-statistics"],
    },
  },
  {
    id: "deepwiki",
    name: "deepwiki",
    label: "DeepWiki",
    publisher: "Cognition",
    category: "knowledge",
    docs: "https://docs.devin.ai/work-with-devin/deepwiki-mcp",
    config: { type: "http", url: "https://mcp.deepwiki.com/mcp" },
  },
  {
    id: "brave",
    name: "brave-search",
    label: "Brave Search",
    publisher: "Brave",
    category: "knowledge",
    docs: "https://github.com/brave/brave-search-mcp-server",
    config: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@brave/brave-search-mcp-server", "--transport", "stdio"],
    },
    credential: { key: "BRAVE_API_KEY" },
  },
  {
    id: "tavily",
    name: "tavily",
    label: "Tavily",
    publisher: "Tavily",
    category: "knowledge",
    docs: "https://github.com/tavily-ai/tavily-mcp",
    config: { type: "stdio", command: "npx", args: ["-y", "tavily-mcp@latest"] },
    credential: { key: "TAVILY_API_KEY" },
  },
  {
    id: "learn",
    name: "ms-learn",
    label: "Microsoft Learn",
    publisher: "Microsoft",
    category: "knowledge",
    docs: "https://learn.microsoft.com/training/support/mcp",
    config: { type: "http", url: "https://learn.microsoft.com/api/mcp" },
  },
  {
    id: "aws",
    name: "aws-knowledge",
    label: "AWS Knowledge",
    publisher: "Amazon Web Services",
    category: "knowledge",
    docs: "https://awslabs.github.io/mcp/servers/aws-knowledge-mcp-server",
    config: { type: "http", url: "https://knowledge-mcp.global.api.aws" },
  },
  {
    id: "git",
    name: "git",
    label: "Git",
    publisher: "MCP",
    category: "developer",
    docs: `${reference}/git`,
    config: { type: "stdio", command: "uvx", args: ["mcp-server-git"] },
  },
  {
    id: "memory",
    name: "memory",
    label: "Memory",
    publisher: "MCP",
    category: "productivity",
    docs: `${reference}/memory`,
    config: { type: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"] },
  },
  {
    id: "fetch",
    name: "fetch",
    label: "Fetch",
    publisher: "MCP",
    category: "knowledge",
    docs: `${reference}/fetch`,
    config: { type: "stdio", command: "uvx", args: ["mcp-server-fetch"] },
  },
  {
    id: "time",
    name: "time",
    label: "Time",
    publisher: "MCP",
    category: "productivity",
    docs: `${reference}/time`,
    config: { type: "stdio", command: "uvx", args: ["mcp-server-time"] },
  },
  {
    id: "thinking",
    name: "sequential-thinking",
    label: "Sequential Thinking",
    publisher: "MCP",
    category: "productivity",
    docs: `${reference}/sequentialthinking`,
    config: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
    },
  },
] as const satisfies readonly PluginDefinition[];

export type Plugin = PluginDefinition & { id: (typeof definitions)[number]["id"] };
export const catalog: readonly Plugin[] = definitions;

export function pluginConfig(plugin: Plugin, input: string): ManagedMcpConfig {
  const { config, credential } = plugin;
  const value = input.trim();
  if (!credential || !value) return config;
  if (config.type === "stdio") return { ...config, env: { [credential.key]: value } };
  return { ...config, headers: { [credential.key]: `Bearer ${value.replace(/^Bearer\s+/i, "")}` } };
}

export function credentialLabelKey(plugin: Plugin) {
  return plugin.credential?.optional
    ? "settings.mcp.market.optionalKey"
    : plugin.id === "github" || plugin.id === "sentry"
      ? "settings.mcp.market.token"
      : "settings.mcp.market.apiKey";
}

export function availableName(name: string, names: string[]): string {
  const taken = new Set(names.map((item) => item.toLowerCase()));
  let result = name;
  for (let n = 2; taken.has(result); n++) result = `${name}-${n}`;
  return result;
}
