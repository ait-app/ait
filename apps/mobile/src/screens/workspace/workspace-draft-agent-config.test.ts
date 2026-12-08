import { describe, expect, it } from "vitest";
import { buildWorkspaceDraftAgentConfig } from "./workspace-draft-agent-config";

describe("workspace-draft-agent-config", () => {
  it.each(["codex", "claude"])("configures Cua over stdio for %s when requested", (provider) => {
    const config = buildWorkspaceDraftAgentConfig({
      provider,
      cwd: "/tmp/project",
      computerUse: true,
    });
    expect(config.mcpServers).toEqual({
      "cua-driver": { type: "stdio", command: "cua-driver", args: ["mcp"] },
    });
  });

  it("omits the driver for a provider without desktop support", () => {
    const config = buildWorkspaceDraftAgentConfig({
      provider: "omp",
      cwd: "/tmp/project",
      computerUse: true,
    });
    expect(config.mcpServers).toBeUndefined();
  });

  it("builds chat-only config for workspace draft agents", () => {
    expect(
      buildWorkspaceDraftAgentConfig({
        provider: "codex",
        cwd: "/tmp/project",
        modeId: "auto",
        model: "gpt-5.4",
        thinkingOptionId: "high",
      }),
    ).toEqual({
      provider: "codex",
      cwd: "/tmp/project",
      modeId: "auto",
      model: "gpt-5.4",
      thinkingOptionId: "high",
    });
  });
});
