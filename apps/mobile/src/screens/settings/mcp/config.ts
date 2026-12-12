import { z } from "zod";
import type { ManagedMcpConfig } from "@ait/protocol/messages";

export interface McpDraft {
  name?: string;
  config: ManagedMcpConfig;
}

export const templates: (McpDraft & { name: string; label: string })[] = [
  {
    name: "github",
    label: "GitHub",
    config: {
      type: "http",
      url: "https://api.githubcopilot.com/mcp/",
      headers: { Authorization: "" },
    },
  },
  {
    name: "context7",
    label: "Context7",
    config: { type: "http", url: "https://mcp.context7.com/mcp", headers: { Authorization: "" } },
  },
  {
    name: "ms-learn",
    label: "Microsoft Learn",
    config: { type: "http", url: "https://learn.microsoft.com/api/mcp" },
  },
  {
    name: "playwright",
    label: "Playwright",
    config: { type: "stdio", command: "npx", args: ["-y", "@playwright/mcp@latest"] },
  },
  {
    name: "chrome-devtools",
    label: "Chrome DevTools",
    config: {
      type: "stdio",
      command: "npx",
      args: ["-y", "chrome-devtools-mcp@latest", "--no-usage-statistics"],
    },
  },
  {
    name: "memory",
    label: "Memory",
    config: { type: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"] },
  },
  {
    name: "sequential-thinking",
    label: "Sequential Thinking",
    config: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
    },
  },
  {
    name: "fetch",
    label: "Fetch",
    config: { type: "stdio", command: "uvx", args: ["mcp-server-fetch"] },
  },
  {
    name: "git",
    label: "Git",
    config: { type: "stdio", command: "uvx", args: ["mcp-server-git"] },
  },
  {
    name: "time",
    label: "Time",
    config: { type: "stdio", command: "uvx", args: ["mcp-server-time"] },
  },
];

const text = z
  .string()
  .regex(/^[^\r\n]*$/)
  .refine((value) => !value.includes("\0"));
const values = z.record(text.min(1), text).optional();
const stdio = z.strictObject({
  type: z.literal("stdio").default("stdio"),
  command: text.min(1),
  args: z.array(text.min(1)).optional(),
  env: values,
});
const http = z.strictObject({
  type: z.literal("http").default("http"),
  url: text.regex(/^https?:\/\/\S+$/),
  headers: values,
});
const configSchema = z.union([stdio, http]);

function parseJson(raw: string): McpDraft | null {
  const object = JSON.parse(raw);
  const single = configSchema.safeParse(object);
  if (single.success) return { config: single.data };
  const entries = Object.entries(object.mcpServers ?? object.servers ?? object);
  if (entries.length !== 1) return null;
  const [[name, server]] = entries;
  const parsed = configSchema.safeParse(server);
  return parsed.success ? { name, config: parsed.data } : null;
}

// Tokenize a single argument vector without running shell syntax or expanding host variables.
function commandWords(raw: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let quote = "";
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (char === "\\" && quote !== "'") {
      const next = raw[++i];
      if (next === undefined) return null;
      if (next !== "\n") word += next;
    } else if (quote) {
      if (char === quote) {
        if (!word && (!raw[i + 1] || /\s/.test(raw[i + 1]))) return null;
        quote = "";
      } else {
        word += char;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (/[|&;<>`$\r\n]/.test(char)) {
      return null;
    } else if (/\s/.test(char)) {
      if (word) words.push(word);
      word = "";
    } else {
      word += char;
    }
  }
  if (quote) return null;
  if (word) words.push(word);
  return words;
}

function parseCommand(words: string[]): McpDraft | null {
  const cli = words[0] === "claude" || words[0] === "codex";
  if (cli && (words[1] !== "mcp" || words[2] !== "add")) return null;
  let name: string | undefined;
  let transport: string | undefined;
  let url: string | undefined;
  const headers = new Map<string, string>();
  const env = new Map<string, string>();
  let index = cli ? 3 : 0;
  while (cli && index < words.length) {
    const flag = words[index++];
    if (flag === "--") break;
    if (!flag.startsWith("-")) {
      if (!name) name = flag;
      else if (!url && /^https?:\/\//.test(flag)) url = flag;
      else {
        index--;
        break;
      }
      continue;
    }
    const value = words[index++];
    if (!value) return null;
    if (flag === "--url" && !url) url = value;
    else if ((flag === "--transport" || flag === "-t") && !transport) transport = value;
    else if (
      words[0] === "claude" &&
      (flag === "--scope" || flag === "-s") &&
      ["user", "project", "local"].includes(value)
    )
      continue;
    else if (flag === "--env" || flag === "-e" || flag === "--header" || flag === "-H") {
      const header = flag === "--header" || flag === "-H";
      const split = value.indexOf(header ? ":" : "=");
      if (split < 1) return null;
      const map = header ? headers : env;
      const key = value.slice(0, split);
      if (map.has(key)) return null;
      const raw = value.slice(split + 1);
      map.set(key, header ? raw.trimStart() : raw);
    } else return null;
  }
  if (cli && !name) return null;
  if (url) {
    if (env.size || index < words.length || (transport && transport !== "http")) return null;
    return { name, config: http.parse({ url, headers: Object.fromEntries(headers) }) };
  }
  if (headers.size || (transport && transport !== "stdio")) return null;
  const command = words[index++];
  if (!cli && command !== "npx" && command !== "uvx") return null;
  return {
    name,
    config: stdio.parse({ command, args: words.slice(index), env: Object.fromEntries(env) }),
  };
}

/** Only one unambiguous, supported server may prefill the editor. Never surface parse errors containing credentials. */
export function parseMcpPaste(input: string): McpDraft | null {
  const raw = input.trim();
  try {
    if (raw.startsWith("{")) return parseJson(raw);
    if (/^https?:\/\//.test(raw)) return { config: http.parse({ url: raw }) };
    const words = commandWords(raw);
    return words && parseCommand(words);
  } catch {
    return null;
  }
}
