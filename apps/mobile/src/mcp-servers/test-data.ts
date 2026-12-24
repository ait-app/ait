import type { McpSnapshot } from "@ait/protocol/messages";

export const snapshot: McpSnapshot = {
  providers: [
    {
      id: "claude",
      status: "ready",
      configPath: "/h/.claude.json",
      transports: ["stdio", "http"],
      supportsCwd: false,
    },
    {
      id: "codex",
      status: "ready",
      configPath: "/h/.codex/config.toml",
      transports: ["stdio"],
      supportsCwd: true,
    },
    {
      id: "pi",
      status: "ready",
      configPath: "/h/.pi/mcp.json",
      transports: ["stdio", "http"],
      supportsCwd: false,
    },
    {
      id: "omp",
      status: "unreadable",
      configPath: "/h/.omp/mcp.json",
      transports: [],
      supportsCwd: false,
    },
    {
      id: "opencode",
      status: "missing",
      configPath: "/h/opencode.json",
      transports: [],
      supportsCwd: false,
    },
  ],
  servers: [
    {
      name: "docs",
      type: "http",
      endpoint: "https://docs.example.com/mcp",
      secretKeys: ["Authorization"],
      differs: false,
      cells: [
        { provider: "claude", state: "enabled" },
        { provider: "codex", state: "unsupported" },
        { provider: "pi", state: "absent" },
      ],
    },
    {
      name: "files",
      type: "stdio",
      endpoint: "npx files-mcp",
      secretKeys: ["TOKEN"],
      differs: true,
      cells: [
        { provider: "claude", state: "enabled" },
        { provider: "codex", state: "disabled" },
        { provider: "pi", state: "absent" },
      ],
    },
  ],
};
