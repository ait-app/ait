import { describe, expect, it } from "vitest";
import {
  buildWorkspaceCreationRequestKey,
  canReuseCreatedWorkspace,
  type WorkspaceCreationRequestIdentity,
} from "./creation-request-key";

const base: WorkspaceCreationRequestIdentity = {
  serverId: "srv_1",
  projectId: "prj_1",
  sourceDirectory: "/repo",
  isolation: "worktree",
  selectedItem: {
    kind: "branch",
    name: "main",
    refName: "refs/heads/main",
    accessibilityLabel: "main, local branch",
  },
  superWorkspaceProjectIds: ["prj_1"],
};

describe("buildWorkspaceCreationRequestKey", () => {
  it("is stable for the same request", () => {
    expect(buildWorkspaceCreationRequestKey(base)).toBe(
      buildWorkspaceCreationRequestKey({ ...base }),
    );
  });

  it.each<[string, Partial<WorkspaceCreationRequestIdentity>]>([
    ["host", { serverId: "srv_2" }],
    ["project", { projectId: "prj_2" }],
    ["source directory", { sourceDirectory: "/other" }],
    ["isolation", { isolation: "local" }],
    ["sandbox", { isolation: "sandboxed-worktree" }],
    [
      "base branch",
      {
        selectedItem: {
          kind: "branch",
          name: "dev",
          refName: "refs/heads/dev",
          accessibilityLabel: "dev, local branch",
        },
      },
    ],
    ["default base", { selectedItem: null }],
  ])("changes when the %s changes", (_label, change) => {
    expect(buildWorkspaceCreationRequestKey({ ...base, ...change })).not.toBe(
      buildWorkspaceCreationRequestKey(base),
    );
  });

  it("ignores the base selection for local and read-only workspaces", () => {
    for (const isolation of ["local", "readonly"] as const) {
      const directory = { ...base, isolation };
      expect(buildWorkspaceCreationRequestKey({ ...directory, selectedItem: null })).toBe(
        buildWorkspaceCreationRequestKey(directory),
      );
    }
  });

  it("distinguishes a read-only workspace from a local one in the same directory", () => {
    expect(buildWorkspaceCreationRequestKey({ ...base, isolation: "readonly" })).not.toBe(
      buildWorkspaceCreationRequestKey({ ...base, isolation: "local" }),
    );
  });
});

describe("buildWorkspaceCreationRequestKey for a super workspace", () => {
  const superBase: WorkspaceCreationRequestIdentity = {
    ...base,
    isolation: "super-workspace",
    superWorkspaceProjectIds: ["prj_1", "prj_2"],
  };

  it("follows its projects and not the single project or base selection", () => {
    const key = buildWorkspaceCreationRequestKey(superBase);
    expect(
      buildWorkspaceCreationRequestKey({
        ...superBase,
        projectId: "prj_2",
        sourceDirectory: "/other",
        selectedItem: null,
      }),
    ).toBe(key);
    expect(
      buildWorkspaceCreationRequestKey({ ...superBase, superWorkspaceProjectIds: ["prj_1"] }),
    ).not.toBe(key);
    expect(buildWorkspaceCreationRequestKey({ ...superBase, serverId: "srv_2" })).not.toBe(key);
  });

  it("ignores the super workspace picks for every other isolation", () => {
    expect(buildWorkspaceCreationRequestKey({ ...base, superWorkspaceProjectIds: [] })).toBe(
      buildWorkspaceCreationRequestKey(base),
    );
  });
});

describe("canReuseCreatedWorkspace", () => {
  const requestKey = buildWorkspaceCreationRequestKey(base);

  it("reuses the workspace for a matching request without an agent", () => {
    expect(
      canReuseCreatedWorkspace({ cachedRequestKey: requestKey, requestKey, createsAgent: false }),
    ).toBe(true);
  });

  it("creates again when the request changed", () => {
    expect(
      canReuseCreatedWorkspace({ cachedRequestKey: "other", requestKey, createsAgent: false }),
    ).toBe(false);
  });

  it("creates again when the request needs an agent created with the workspace", () => {
    expect(
      canReuseCreatedWorkspace({ cachedRequestKey: requestKey, requestKey, createsAgent: true }),
    ).toBe(false);
  });
});
