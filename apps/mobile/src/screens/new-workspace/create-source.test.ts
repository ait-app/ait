import { describe, expect, it } from "vitest";
import { buildWorkspaceCreateSource, withWorktreeSlug } from "./create-source";

const base = {
  projectId: "p1",
  sourceDirectory: "/repo",
  checkoutRequest: { action: "branch-off" as const, refName: "refs/heads/main" },
  superWorkspaceProjectIds: ["p1", "p2"],
};

describe("buildWorkspaceCreateSource", () => {
  it("asks for one worktree per selected project in a super workspace", () => {
    expect(buildWorkspaceCreateSource({ ...base, isolation: "super-workspace" })).toEqual({
      kind: "super_workspace",
      projectIds: ["p1", "p2"],
    });
  });

  it("leaves the super workspace picks out of every other source", () => {
    expect(buildWorkspaceCreateSource({ ...base, isolation: "sandboxed-worktree" })).toEqual({
      kind: "worktree",
      cwd: "/repo",
      projectId: "p1",
      action: "branch-off",
      refName: "refs/heads/main",
      sandbox: "worktree_writes",
    });
    expect(buildWorkspaceCreateSource({ ...base, isolation: "readonly" })).toEqual({
      kind: "directory",
      path: "/repo",
      projectId: "p1",
      sandbox: "read_only",
    });
    expect(buildWorkspaceCreateSource({ ...base, isolation: "local" })).toEqual({
      kind: "directory",
      path: "/repo",
      projectId: "p1",
    });
  });
});

describe("withWorktreeSlug", () => {
  it("names the sources that create a directory", () => {
    const superSource = buildWorkspaceCreateSource({ ...base, isolation: "super-workspace" });
    expect(withWorktreeSlug(superSource, "holy-gorilla")).toEqual({
      ...superSource,
      worktreeSlug: "holy-gorilla",
    });
    const worktree = buildWorkspaceCreateSource({ ...base, isolation: "worktree" });
    expect(withWorktreeSlug(worktree, "holy-gorilla")).toMatchObject({
      worktreeSlug: "holy-gorilla",
    });
    const local = buildWorkspaceCreateSource({ ...base, isolation: "local" });
    expect(withWorktreeSlug(local, "holy-gorilla")).toBe(local);
  });
});
