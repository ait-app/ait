import type { WorkspaceIsolation } from "@/create-agent-preferences/preferences";
import type { CheckoutStatusPayload } from "@/git/checkout-status-cache";
import type { WorkspaceStructureHostPlacement } from "@/projects/workspace-structure";

export type WorktreeSupport = WorkspaceStructureHostPlacement["worktreeSupport"];

/** The facts of a live checkout status that decide whether its directory can host a worktree. */
export type WorktreeProbe = Pick<CheckoutStatusPayload, "isGit" | "error" | "branchStatus"> & {
  canIsolateDirectory?: boolean;
};

/**
 * Whether the selected project can host a worktree. The live status of its directory decides
 * once it has been read. Until then, and when the read failed, the kind recorded with the
 * project stands in: the host updates that record only as it creates or refreshes the
 * project's workspaces, so it can lag behind a `git init` or a removed repository.
 */
export function resolveWorktreeSupport(
  recorded: WorktreeSupport,
  probe: WorktreeProbe | null,
): WorktreeSupport {
  if (!probe || probe.error) return recorded;
  if (!probe.isGit) return "unsupported";
  // A new worktree starts from the current branch unless another ref is picked, and a HEAD
  // with no commit cannot be branched from. That is a new repository or an empty clone; the
  // rarer states where other refs exist (an orphan branch, a fetch with nothing checked out)
  // end with the first commit or checkout.
  return probe.branchStatus?.headSha === null ? "unsupported" : "supported";
}

/**
 * Whether the selected directory is outside Git and its host can make an isolated copy of it.
 * The worktree levels then create that copy, with no branch to pick.
 */
export function copiesDirectory(probe: WorktreeProbe | null): boolean {
  return probe !== null && !probe.error && !probe.isGit && probe.canIsolateDirectory === true;
}

export interface IsolationAvailability {
  /** The project can host a Git worktree or, outside Git, an isolated copy. */
  canCreateWorktree: boolean;
  canSandboxWorktree: boolean;
  /** The host can create super workspaces and has a Git project to put in one. */
  canCreateSuperWorkspace: boolean;
  /** The host can run a local directory read-only; needs no worktree support. */
  canReadOnly: boolean;
}

/** True for every isolation level that places the workspace in one new managed worktree. */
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
  if (isolation === "super-workspace" && availability.canCreateSuperWorkspace) return isolation;
  if (!availability.canCreateWorktree || isolation === "local") return "local";
  if (isolation === "super-workspace") return "worktree";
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
  if (availability.canCreateSuperWorkspace) levels.push("super-workspace");
  if (availability.canReadOnly) levels.push("readonly");
  return levels;
}

/** Map a picker option id back to an isolation level, treating unknown ids as local. */
export function parseIsolationOptionId(id: string): WorkspaceIsolation {
  return id === "worktree" ||
    id === "sandboxed-worktree" ||
    id === "super-workspace" ||
    id === "readonly"
    ? id
    : "local";
}
