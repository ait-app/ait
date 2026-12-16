import type { AgentMode } from "@ait/protocol/agent-types";

export const PLAN_MODE_FEATURE_ID = "plan_mode";
export const FAST_MODE_FEATURE_ID = "fast_mode";
export const SPEED_FEATURE_ID = "service_tier";

/** Only an explicit selection in this session may grant AIT Agent unattended Bash. */
export function isSessionOnlyMode(provider: string, modeId: string | null | undefined): boolean {
  return provider === "ait-agent" && modeId?.trim() === "yolo";
}

/** Older hosts still offer read-only under its original ID. */
export function resolveLegacyModeId(
  provider: string,
  modeId: string,
  options: readonly (string | Pick<AgentMode, "id">)[],
): string {
  if (provider !== "ait-agent" || modeId !== "read-only") return modeId;
  const ids = options.map((option) => (typeof option === "string" ? option : option.id));
  return ids.includes("plan") && !ids.includes(modeId) ? "plan" : modeId;
}

export function isPlanningAgentMode(mode: Pick<AgentMode, "id" | "colorTier">): boolean {
  return mode.colorTier === "planning" || mode.id === "plan" || mode.id.endsWith("#plan");
}

export function resolveNonPlanningModeId(
  modes: readonly AgentMode[],
  defaultModeId: string | null,
): string | null {
  const defaultMode = modes.find((mode) => mode.id === defaultModeId);
  if (defaultMode && !isPlanningAgentMode(defaultMode)) {
    return defaultMode.id;
  }
  return modes.find((mode) => !isPlanningAgentMode(mode))?.id ?? null;
}
