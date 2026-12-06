import type { AgentSessionConfig } from "@ait/protocol/agent-types";

export function supportsDraftComputerUse(provider: string | null): boolean {
  return provider === "codex" || provider === "claude";
}

export function buildWorkspaceDraftAgentConfig(input: {
  provider: AgentSessionConfig["provider"];
  cwd: string;
  modeId?: string;
  model?: string;
  thinkingOptionId?: string;
  featureValues?: Record<string, unknown>;
  computerUse?: boolean;
}): AgentSessionConfig {
  return {
    provider: input.provider,
    cwd: input.cwd,
    ...(input.modeId ? { modeId: input.modeId } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.thinkingOptionId ? { thinkingOptionId: input.thinkingOptionId } : {}),
    ...(input.featureValues ? { featureValues: input.featureValues } : {}),
    ...(input.computerUse && supportsDraftComputerUse(input.provider)
      ? {
          mcpServers: {
            "cua-driver": { type: "stdio" as const, command: "cua-driver", args: ["mcp"] },
          },
        }
      : {}),
  };
}
