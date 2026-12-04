import type { WorkspaceIsolation } from "@/create-agent-preferences/preferences";

export interface IsolationAvailability {
  canCreateWorktree: boolean;
  canSandboxWorktree: boolean;
  /** The host can run a local directory read-only; needs no worktree support. */
  canReadOnly: boolean;
}

/** True for every isolation level that places the workspace in a new Paseo-owned worktree. */
export function createsWorktree(isolation: WorkspaceIsolation): boolean {
  return isolation === "worktree" || isolation === "sandboxed-worktree";
}

/**
 * Downgrade a remembered choice to the strongest level the selected host and project support.
 * The trigger always shows the effective level, so a fallback is never hidden from the user.
 */
export function resolveEffectiveIsolation(
  isolation: WorkspaceIsolation,
  availability: IsolationAvailability,
): WorkspaceIsolation {
  if (isolation === "readonly") return availability.canReadOnly ? "readonly" : "local";
  if (!availability.canCreateWorktree || isolation === "local") return "local";
  if (isolation === "sandboxed-worktree" && !availability.canSandboxWorktree) return "worktree";
  return isolation;
}

/** Isolation levels offered in the picker: placements weakest first, then read-only. */
export function availableIsolations(availability: IsolationAvailability): WorkspaceIsolation[] {
  const levels: WorkspaceIsolation[] = ["local"];
  if (availability.canCreateWorktree) levels.push("worktree");
  if (availability.canCreateWorktree && availability.canSandboxWorktree) {
    levels.push("sandboxed-worktree");
  }
  if (availability.canReadOnly) levels.push("readonly");
  return levels;
}

/** Map a picker option id back to an isolation level, treating unknown ids as local. */
export function parseIsolationOptionId(id: string): WorkspaceIsolation {
  return id === "worktree" || id === "sandboxed-worktree" || id === "readonly" ? id : "local";
}
