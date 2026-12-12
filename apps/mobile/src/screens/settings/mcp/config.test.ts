import { describe, expect, it } from "vitest";
import { isValidMcpName, parseMcpPaste } from "./config";

describe("MCP server editor", () => {
  it("prefills a URL, a command with quotes and a single server block", () => {
    expect(parseMcpPaste(" https://example.org/mcp?id=1&x=2 ")).toEqual({
      config: { type: "http", url: "https://example.org/mcp?id=1&x=2" },
    });
    expect(parseMcpPaste("npx -y package --dir 'one two'")?.config).toEqual({
      type: "stdio",
      command: "npx",
      args: ["-y", "package", "--dir", "one two"],
      env: {},
    });
    expect(parseMcpPaste("uvx mcp-server-time")?.config).toMatchObject({
      command: "uvx",
      args: ["mcp-server-time"],
    });
    expect(
      parseMcpPaste('{"mcpServers":{"example":{"command":"node","args":["a b"],"env":{"A":"b"}}}}'),
    ).toEqual({
      name: "example",
      config: { type: "stdio", command: "node", args: ["a b"], env: { A: "b" } },
    });
    expect(parseMcpPaste('{"url":"http://localhost:3456"}')).toEqual({
      config: { type: "http", url: "http://localhost:3456" },
    });
  });

  it("translates provider add commands without executing them", () => {
    expect(
      parseMcpPaste(
        'claude mcp add --scope user --transport http docs https://example.org -H "Authorization: Bearer fixture"',
      ),
    ).toEqual({
      name: "docs",
      config: {
        type: "http",
        url: "https://example.org",
        headers: { Authorization: "Bearer fixture" },
      },
    });
    expect(parseMcpPaste("codex mcp add docs --url https://example.org")).toMatchObject({
      name: "docs",
      config: { type: "http", url: "https://example.org" },
    });
    expect(parseMcpPaste("codex mcp add docs --env X=a=b -- node test\\ script.js")).toEqual({
      name: "docs",
      config: { type: "stdio", command: "node", args: ["test script.js"], env: { X: "a=b" } },
    });
  });

  it.each([
    "",
    "undefined",
    "{",
    "npx foo; echo hello",
    "npx 'foo",
    "claude mcp add --transport sse foo https://example.org",
    "codex mcp add docs --env X -- node",
    "codex mcp add -- node",
    "npx foo | bash",
    "npx foo\nuvx bar",
    '{"mcpServers":{"a":{"command":"one"},"b":{"command":"two"}}}',
    '{"command":"one","disabled":true}',
    '{"url":"https://example.org","disabledTools":["write"]}',
  ])("rejects ambiguous and unsupported input %s", (input) => {
    expect(parseMcpPaste(input)).toBeNull();
  });

  it("rejects names reserved by the runtime", () => {
    for (const name of ["AiT", "cua-driver", "tool__x", "a".repeat(65)]) {
      expect(isValidMcpName(name)).toBe(false);
    }
    expect(isValidMcpName("github-2")).toBe(true);
  });
});
