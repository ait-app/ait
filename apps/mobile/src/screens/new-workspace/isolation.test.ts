import { describe, expect, it } from "vitest";
import {
  availableIsolations,
  copiesDirectory,
  createsWorktree,
  parseIsolationOptionId,
  resolveEffectiveIsolation,
  resolveWorktreeSupport,
  type WorktreeProbe,
} from "./isolation";

const noWorktree = {
  canCreateWorktree: false,
  canSandboxWorktree: false,
  canCreateSuperWorkspace: false,
  canReadOnly: false,
};
const noSandbox = { ...noWorktree, canCreateWorktree: true };
const readOnlyNonGit = { ...noWorktree, canReadOnly: true };
const full = {
  canCreateWorktree: true,
  canSandboxWorktree: true,
  canCreateSuperWorkspace: true,
  canReadOnly: true,
};

function probe(overrides: Partial<WorktreeProbe> = {}): WorktreeProbe {
  return {
    isGit: true,
    error: null,
    branchStatus: { headSha: "abc123", hasConflicts: false, remoteRef: null, aheadBehind: null },
    ...overrides,
  };
}

describe("resolveWorktreeSupport", () => {
  it("uses the recorded kind until the directory has been read", () => {
    expect(resolveWorktreeSupport("supported", null)).toBe("supported");
    expect(resolveWorktreeSupport("unsupported", null)).toBe("unsupported");
    expect(resolveWorktreeSupport("unknown", null)).toBe("unknown");
  });

  it("lets the live status overrule a recorded kind that has gone stale", () => {
    // Recorded as a Git project, but the repository is gone.
    expect(resolveWorktreeSupport("supported", probe({ isGit: false, branchStatus: null }))).toBe(
      "unsupported",
    );
    // Recorded as a plain directory before `git init` and a first commit.
    expect(resolveWorktreeSupport("unsupported", probe())).toBe("supported");
    expect(resolveWorktreeSupport("unknown", probe())).toBe("supported");
  });

  it("rules out a repository whose HEAD has no commit to branch from", () => {
    // A new repository or a clone of an empty remote. A same-named remote branch does not
    // change it: the default base is the current branch, which has no commit.
    for (const remoteRef of [null, "refs/remotes/origin/main"]) {
      const unborn = probe({
        branchStatus: { headSha: null, hasConflicts: false, remoteRef, aheadBehind: null },
      });
      expect(resolveWorktreeSupport("supported", unborn)).toBe("unsupported");
    }
  });

  it("accepts a Git checkout from a host that reports no branch status", () => {
    expect(resolveWorktreeSupport("unsupported", probe({ branchStatus: undefined }))).toBe(
      "supported",
    );
    expect(resolveWorktreeSupport("unsupported", probe({ branchStatus: null }))).toBe("supported");
  });

  it("keeps the recorded kind when the read failed", () => {
    // A failed read carries `isGit: false` whatever the directory holds.
    const failed = probe({
      isGit: false,
      branchStatus: null,
      error: { code: "UNKNOWN", message: "git timed out" },
    });
    expect(resolveWorktreeSupport("supported", failed)).toBe("supported");
    expect(resolveWorktreeSupport("unsupported", failed)).toBe("unsupported");
  });
});

describe("copiesDirectory", () => {
  const directory = probe({ isGit: false, branchStatus: null, canIsolateDirectory: true });

  it("accepts a directory outside Git whose host can copy it", () => {
    expect(copiesDirectory(directory)).toBe(true);
    // The directory still cannot join a super workspace, which needs Git members.
    expect(resolveWorktreeSupport("unsupported", directory)).toBe("unsupported");
  });

  it("needs a successful read, and leaves Git checkouts to worktrees", () => {
    expect(copiesDirectory(null)).toBe(false);
    expect(copiesDirectory({ ...directory, isGit: true })).toBe(false);
    expect(copiesDirectory({ ...directory, canIsolateDirectory: false })).toBe(false);
    // Hosts from before this feature leave the field out.
    expect(copiesDirectory({ ...directory, canIsolateDirectory: undefined })).toBe(false);
    const error = { code: "UNKNOWN" as const, message: "git timed out" };
    expect(copiesDirectory({ ...directory, error })).toBe(false);
  });
});

describe("resolveEffectiveIsolation", () => {
  it("keeps a supported choice", () => {
    expect(resolveEffectiveIsolation("sandboxed-worktree", full)).toBe("sandboxed-worktree");
    expect(resolveEffectiveIsolation("worktree", full)).toBe("worktree");
    expect(resolveEffectiveIsolation("local", full)).toBe("local");
    expect(resolveEffectiveIsolation("readonly", full)).toBe("readonly");
    expect(resolveEffectiveIsolation("super-workspace", full)).toBe("super-workspace");
  });

  it("keeps a super workspace when the selected project itself cannot host a worktree", () => {
    const otherProjectIsGit = { ...noWorktree, canCreateSuperWorkspace: true };
    expect(resolveEffectiveIsolation("super-workspace", otherProjectIsGit)).toBe("super-workspace");
  });

  it("falls back from a super workspace to the nearest level the host supports", () => {
    expect(resolveEffectiveIsolation("super-workspace", noSandbox)).toBe("worktree");
    expect(resolveEffectiveIsolation("super-workspace", noWorktree)).toBe("local");
  });

  it("falls back from sandboxed to a plain worktree when the host cannot confine writes", () => {
    expect(resolveEffectiveIsolation("sandboxed-worktree", noSandbox)).toBe("worktree");
  });

  it("falls back to local when the project cannot host a worktree", () => {
    expect(resolveEffectiveIsolation("sandboxed-worktree", noWorktree)).toBe("local");
    expect(resolveEffectiveIsolation("worktree", noWorktree)).toBe("local");
  });

  it("keeps read-only in a directory that cannot host a worktree", () => {
    expect(resolveEffectiveIsolation("readonly", readOnlyNonGit)).toBe("readonly");
  });

  it("falls back from read-only to local when the host cannot run read-only", () => {
    expect(resolveEffectiveIsolation("readonly", noSandbox)).toBe("local");
    expect(resolveEffectiveIsolation("readonly", noWorktree)).toBe("local");
  });
});

describe("availableIsolations", () => {
  it("offers the sandboxed level only on hosts that can confine writes", () => {
    expect(availableIsolations(noSandbox)).toEqual(["local", "worktree"]);
    expect(availableIsolations(noWorktree)).toEqual(["local"]);
  });

  it("lists read-only last whenever the host advertises it", () => {
    expect(availableIsolations(full)).toEqual([
      "local",
      "worktree",
      "sandboxed-worktree",
      "super-workspace",
      "readonly",
    ]);
    expect(availableIsolations({ ...noSandbox, canReadOnly: true })).toEqual([
      "local",
      "worktree",
      "readonly",
    ]);
    expect(availableIsolations(readOnlyNonGit)).toEqual(["local", "readonly"]);
  });
});

describe("createsWorktree", () => {
  it("is true for both worktree levels only", () => {
    expect(createsWorktree("worktree")).toBe(true);
    expect(createsWorktree("sandboxed-worktree")).toBe(true);
    expect(createsWorktree("local")).toBe(false);
    expect(createsWorktree("readonly")).toBe(false);
    expect(createsWorktree("super-workspace")).toBe(false);
  });
});

describe("parseIsolationOptionId", () => {
  it("round-trips known ids and treats unknown ids as local", () => {
    expect(parseIsolationOptionId("sandboxed-worktree")).toBe("sandboxed-worktree");
    expect(parseIsolationOptionId("worktree")).toBe("worktree");
    expect(parseIsolationOptionId("readonly")).toBe("readonly");
    expect(parseIsolationOptionId("super-workspace")).toBe("super-workspace");
    expect(parseIsolationOptionId("bogus")).toBe("local");
  });
});
