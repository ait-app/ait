import type { SubscribeTerminalRequest } from "@ait/protocol/messages";

const TERMINAL_VISIBLE_RESTORE_SCROLLBACK_LINES = 200;

interface ResolveTerminalRestoreOptionsInput {
  canClaimSize: boolean;
  size: { rows: number; cols: number } | null;
}

export function resolveTerminalRestoreOptions(
  input: ResolveTerminalRestoreOptionsInput,
): NonNullable<SubscribeTerminalRequest["restore"]> {
  return {
    mode: "visible-snapshot",
    scrollbackLines: TERMINAL_VISIBLE_RESTORE_SCROLLBACK_LINES,
    ...(input.canClaimSize && input.size ? { size: input.size } : {}),
  };
}
