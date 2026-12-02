import type {
  AgentNotificationMetadata,
  AgentOrchestrationConfiguration,
  AgentOrchestrationModelFact,
  AgentOrchestrationRole,
  AgentOrchestrationRuntimeInfo,
} from "@ait/protocol/agent-types";
import { AgentOrchestrationRuntimeInfoSchema } from "@ait/protocol/messages";

type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

export interface OrchestrationConfigDisplayRow {
  role: AgentOrchestrationRole;
  label: string;
  value: string;
}

export interface OrchestrationDetailLine {
  key: string;
  text: string;
}

export interface OrchestrationSelectionContext {
  provider?: string | null;
  configuredModelId?: string | null;
  runtimeModelId?: string | null;
}

/**
 * Exact AGY Orchestrator configuration model IDs. Identifies only an explicitly selected AGY
 * Orchestrator configuration when native observation is absent or incompatible; never infers a
 * runtime role and never guesses from arbitrary model name substrings.
 */
const KNOWN_AGY_ORCHESTRATOR_MODEL_IDS = new Set([
  "gemini-pro-orchestrator-neon",
  "gemini-pro-orchestrator",
  "gemini-pro-orchestrator-argon",
]);

export function isSelectedAgyOrchestratorConfig(
  context: OrchestrationSelectionContext | undefined,
): boolean {
  if (!context || context.provider !== "antigravity") return false;
  const effectiveModelId =
    context.configuredModelId?.trim() || context.runtimeModelId?.trim() || "";
  return KNOWN_AGY_ORCHESTRATOR_MODEL_IDS.has(effectiveModelId);
}

export function readOrchestrationRuntimeInfo(
  runtimeInfo: { extra?: Record<string, unknown> } | null | undefined,
): AgentOrchestrationRuntimeInfo | null {
  const candidate = runtimeInfo?.extra?.orchestration;
  if (!candidate || typeof candidate !== "object") return null;
  const parsed = AgentOrchestrationRuntimeInfoSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/**
 * Orchestration facts apply when the host reports a confirmed configuration pair or a
 * planner/executor role. Ordinary single-model turns with `role: null` and no configuration
 * remain unaffected and are never mislabeled as "Phase unknown".
 */
export function hasOrchestrationFacts(
  orchestration: AgentOrchestrationRuntimeInfo | null | undefined,
): orchestration is AgentOrchestrationRuntimeInfo {
  if (!orchestration) return false;
  return Boolean(orchestration.configuration) || orchestration.execution.role !== null;
}

export function isOrchestrationNotificationMetadata(
  metadata: AgentNotificationMetadata | undefined,
): metadata is AgentNotificationMetadata & {
  orchestrationExecutionId: string;
  role: AgentOrchestrationRole;
} {
  return (
    typeof metadata?.orchestrationExecutionId === "string" &&
    metadata.orchestrationExecutionId.trim().length > 0 &&
    (metadata.role === "planner" || metadata.role === "executor")
  );
}

export function getOrchestrationPhaseLabel(role: AgentOrchestrationRole, t: TranslateFn): string {
  return role === "planner"
    ? t("agentControls.orchestration.planningPhase")
    : t("agentControls.orchestration.executionPhase");
}

function getVerifiedModelLabel(model: AgentOrchestrationModelFact | undefined): string | null {
  const label = model?.label?.trim();
  return label && label.length > 0 ? label : null;
}

/**
 * Format the runtime fact row for main surfaces:
 * - Returns `null` for ordinary single-model sessions without orchestration facts.
 * - Shows "Phase unknown" when an explicit AGY Orchestrator configuration is selected without
 *   established observation, or when orchestration state is unknown / role is null / host offline.
 * - Shows only the phase when no verified native model label exists (raw IDs stay in details).
 */
export function formatOrchestrationPhaseFact(
  orchestration: AgentOrchestrationRuntimeInfo | null | undefined,
  t: TranslateFn,
  options?: { disconnected?: boolean; selection?: OrchestrationSelectionContext },
): string | null {
  const hasFacts = hasOrchestrationFacts(orchestration);
  const selectedOrchestrator = isSelectedAgyOrchestratorConfig(options?.selection);
  if (!hasFacts) {
    return selectedOrchestrator ? t("agentControls.orchestration.phaseUnknown") : null;
  }
  const { execution } = orchestration;
  if (options?.disconnected || execution.state === "unknown" || execution.role === null) {
    return t("agentControls.orchestration.phaseUnknown");
  }
  const phase = getOrchestrationPhaseLabel(execution.role, t);
  const modelLabel = getVerifiedModelLabel(execution.model);
  if (!modelLabel) {
    return phase;
  }
  return t("agentControls.orchestration.phaseWithModel", { phase, model: modelLabel });
}

/**
 * Readonly planner/executor configuration rows for the model menu. Returns an empty list when
 * the host reports no configuration so the menu never guesses model pairings.
 */
export function buildOrchestrationConfigRows(
  configuration: AgentOrchestrationConfiguration | null | undefined,
  t: TranslateFn,
): OrchestrationConfigDisplayRow[] {
  if (!configuration) return [];
  const rows: OrchestrationConfigDisplayRow[] = [];
  if (configuration.planner) {
    rows.push({
      role: "planner",
      label: t("agentControls.orchestration.plannerModel"),
      value:
        getVerifiedModelLabel(configuration.planner) ??
        t("agentControls.orchestration.configuredInProvider"),
    });
  }
  if (configuration.executor) {
    rows.push({
      role: "executor",
      label: t("agentControls.orchestration.executorModel"),
      value:
        getVerifiedModelLabel(configuration.executor) ??
        t("agentControls.orchestration.configuredInProvider"),
    });
  }
  return rows;
}

/**
 * Accessible cross-platform details shown inside ContextWindowDetails (hover card / sheet).
 * Raw native model IDs are surfaced only here, never in the main toolbar or runtime fact row.
 */
export function buildOrchestrationDetailLines(
  orchestration: AgentOrchestrationRuntimeInfo | null | undefined,
  t: TranslateFn,
  options?: { disconnected?: boolean; selection?: OrchestrationSelectionContext },
): OrchestrationDetailLine[] {
  const phase = formatOrchestrationPhaseFact(orchestration, t, options);
  if (!phase) {
    return [];
  }
  const lines: OrchestrationDetailLine[] = [{ key: "phase", text: phase }];
  if (!orchestration) {
    return lines;
  }
  const executionModelId = orchestration.execution.model?.id?.trim();
  if (executionModelId && !options?.disconnected && orchestration.execution.state === "current") {
    lines.push({
      key: "execution-model-id",
      text: t("agentControls.orchestration.modelIdDetail", { id: executionModelId }),
    });
  }
  const config = orchestration.configuration;
  if (config?.planner) {
    const label = getVerifiedModelLabel(config.planner);
    const id = config.planner.id.trim();
    const display = label && label !== id ? `${label} (${id})` : id;
    lines.push({
      key: "config-planner",
      text: t("agentControls.orchestration.roleModelDetail", {
        role: t("agentControls.orchestration.plannerModel"),
        model: display,
      }),
    });
  }
  if (config?.executor) {
    const label = getVerifiedModelLabel(config.executor);
    const id = config.executor.id.trim();
    const display = label && label !== id ? `${label} (${id})` : id;
    lines.push({
      key: "config-executor",
      text: t("agentControls.orchestration.roleModelDetail", {
        role: t("agentControls.orchestration.executorModel"),
        model: display,
      }),
    });
  }
  return lines;
}

/**
 * Format an orchestration handoff notification using verified `orchestrationExecutionId` + `role`
 * metadata, preserving the concise handoff semantics ("Switched to execution" / "Returned to
 * planning"). Ordinary notifications without `orchestrationExecutionId` stay untouched.
 */
export function formatOrchestrationNotificationMessage(
  message: string,
  metadata: AgentNotificationMetadata | undefined,
  t: TranslateFn,
): string {
  if (!isOrchestrationNotificationMetadata(metadata)) {
    return message;
  }
  const modelLabel = getVerifiedModelLabel(metadata.model);
  if (metadata.role === "executor") {
    return modelLabel
      ? t("agentControls.orchestration.handoffToExecutionWithModel", { model: modelLabel })
      : t("agentControls.orchestration.handoffToExecution");
  }
  return modelLabel
    ? t("agentControls.orchestration.handoffToPlanningWithModel", { model: modelLabel })
    : t("agentControls.orchestration.handoffToPlanning");
}

/**
 * Format the single-line summary for a collapsed group of >= 2 consecutive handoffs.
 */
export function formatOrchestrationHandoffGroupSummary(
  count: number,
  latest: { message: string; metadata?: AgentNotificationMetadata },
  t: TranslateFn,
): string {
  const latestLabel = formatOrchestrationNotificationMessage(latest.message, latest.metadata, t);
  return t("agentControls.orchestration.handoffGroupSummary", {
    count,
    latest: latestLabel,
  });
}
