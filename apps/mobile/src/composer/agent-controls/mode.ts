import type { AgentMode } from "@ait/protocol/agent-types";
import { isSessionOnlyMode } from "@/agent-controls/policy";

export function resolveNextAgentModeId({
  provider,
  modeOptions,
  selectedMode,
}: {
  provider: string;
  modeOptions: readonly AgentMode[];
  selectedMode: string | null | undefined;
}): string | null {
  if (modeOptions.length < 2) return null;

  const selectedIndex = modeOptions.findIndex((mode) => mode.id === selectedMode);
  const currentIndex = selectedIndex >= 0 ? selectedIndex : 0;
  for (let offset = 1; offset < modeOptions.length; offset++) {
    const next = modeOptions[(currentIndex + offset) % modeOptions.length];
    if (next && !isSessionOnlyMode(provider, next.id)) return next.id;
  }
  return null;
}
