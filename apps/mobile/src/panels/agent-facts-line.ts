import type { AgentMode, AgentModelDefinition } from "@ait/protocol/agent-types";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import { formatAgentModeLabel } from "@/agent-controls/labels";
import {
  formatOrchestrationPhaseFact,
  readOrchestrationRuntimeInfo,
} from "@/agent-controls/orchestration";
import { formatTokenCount } from "@/components/context-window-meter.utils";
import { resolveAgentModelSelection } from "@/composer/agent-controls/utils";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useSessionStore } from "@/stores/session-store";

interface AgentFactsInput {
  models: AgentModelDefinition[] | null;
  runtimeModelId: string | null | undefined;
  configuredModelId: string | null | undefined;
  runtimeThinkingOptionId: string | null | undefined;
  explicitThinkingOptionId: string | null | undefined;
  availableModes: AgentMode[];
  currentModeId: string | null | undefined;
  contextWindowUsedTokens: number | null | undefined;
  contextWindowMaxTokens: number | null | undefined;
  orchestrationPhase?: string | null;
}

/**
 * What the composer's controls and context meter show about a Paseo agent, as one line: model,
 * thinking, confirmed orchestration phase (when active), mode, and context usage, each resolved
 * exactly as its control resolves it. Null until the agent has a model or phase fact.
 */
function buildAgentFactsLine(input: AgentFactsInput): string | null {
  const hasModel = Boolean(input.runtimeModelId?.trim() || input.configuredModelId?.trim());
  const parts: string[] = [];
  if (input.orchestrationPhase) {
    // Runtime facts lead with the verified phase/execution model rather than repeating the
    // configured Orchestrator alias alongside the executor model.
    parts.push(input.orchestrationPhase);
    if (hasModel) {
      const selection = resolveAgentModelSelection(input);
      if (selection.selectedThinkingId) parts.push(selection.displayThinking);
    }
  } else if (hasModel) {
    const selection = resolveAgentModelSelection(input);
    parts.push(selection.displayModel);
    if (selection.selectedThinkingId) parts.push(selection.displayThinking);
  }
  if (parts.length === 0) return null;
  const mode = resolveModeLabel(input.availableModes, input.currentModeId);
  if (mode) parts.push(mode);
  const context = formatContextUsage(input.contextWindowUsedTokens, input.contextWindowMaxTokens);
  if (context) parts.push(context);
  return parts.join(" · ");
}

/** The facts line for a Paseo agent in the session store, kept current as the agent reports. */
export function useAgentFactsLine(serverId: string, agentId: string): string | null {
  const { t } = useTranslation();
  const agent = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      const current = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
      return current
        ? {
            observation: current.observation,
            provider: current.provider,
            cwd: current.cwd,
            runtimeModelId: current.runtimeInfo?.model ?? null,
            configuredModelId: current.model ?? null,
            runtimeThinkingOptionId: current.runtimeInfo?.thinkingOptionId ?? null,
            explicitThinkingOptionId: current.thinkingOptionId ?? null,
            runtimeInfo: current.runtimeInfo ?? null,
            disconnected: session?.client?.isConnected === false,
            availableModes: current.availableModes,
            currentModeId: current.currentModeId,
            contextWindowUsedTokens: current.lastUsage?.contextWindowUsedTokens ?? null,
            contextWindowMaxTokens: current.lastUsage?.contextWindowMaxTokens ?? null,
          }
        : null;
    }),
  );
  const { entries } = useProvidersSnapshot(serverId, { cwd: agent?.cwd });
  const models = entries?.find((entry) => entry.provider === agent?.provider)?.models ?? null;
  if (agent?.observation) {
    const observation = agent.observation;
    if (observation.health === "unavailable") return t("subagents.observationUnavailable");
    if (observation.health === "stale" || observation.status === "unknown")
      return t("subagents.observationUnknown");
    return observation.subtitle ?? t("subagents.observing");
  }
  if (!agent) return null;
  const orchestrationPhase = formatOrchestrationPhaseFact(
    readOrchestrationRuntimeInfo(agent.runtimeInfo),
    t,
    {
      disconnected: agent.disconnected,
      selection: {
        provider: agent.provider,
        configuredModelId: agent.configuredModelId,
        runtimeModelId: agent.runtimeModelId,
      },
    },
  );
  return buildAgentFactsLine({ ...agent, models, orchestrationPhase });
}

/** The mode control shows the current mode, or the provider's first one until the agent reports. */
function resolveModeLabel(modes: AgentMode[], currentModeId: string | null | undefined) {
  const mode = modes.find((candidate) => candidate.id === currentModeId) ?? modes[0];
  return mode ? formatAgentModeLabel(mode) : null;
}

/** The context meter's numbers: used of max, with the share it draws as the ring. */
function formatContextUsage(
  usedTokens: number | null | undefined,
  maxTokens: number | null | undefined,
): string | null {
  if (
    typeof usedTokens !== "number" ||
    typeof maxTokens !== "number" ||
    !Number.isFinite(usedTokens) ||
    !Number.isFinite(maxTokens) ||
    usedTokens < 0 ||
    maxTokens <= 0
  ) {
    return null;
  }
  const percentage = Math.round(Math.min(100, (usedTokens / maxTokens) * 100));
  return `${formatTokenCount(usedTokens)} / ${formatTokenCount(maxTokens)} tokens (${percentage}%)`;
}
