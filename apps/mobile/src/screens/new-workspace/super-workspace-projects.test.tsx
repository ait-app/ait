// @vitest-environment jsdom

import {
  SUPER_WORKSPACE_MAX_PROJECTS,
  SUPER_WORKSPACE_PROJECT_KEY,
} from "@ait/protocol/super-workspace";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { HostProjectListItem } from "@/projects/host-projects";
import {
  resolveSuperWorkspaceMembers,
  superWorkspaceCandidates,
  toggleSuperWorkspaceMember,
  useSuperWorkspaceProjects,
} from "./super-workspace-projects";

function project(
  id: string,
  overrides: {
    serverId?: string;
    projectKey?: string;
    worktreeSupport?: "supported" | "unsupported";
  } = {},
): HostProjectListItem {
  const worktreeSupport = overrides.worktreeSupport ?? "supported";
  return {
    viewKey: id,
    projectKey: overrides.projectKey ?? id,
    projectName: id,
    projectKind: worktreeSupport === "supported" ? "git" : "non_git",
    iconWorkingDir: `/work/${id}`,
    hosts: [
      {
        serverId: overrides.serverId ?? "host",
        projectId: `prj_${id}`,
        iconWorkingDir: `/work/${id}`,
        worktreeSupport,
      },
    ],
    workspaceKeys: [],
  };
}

const alpha = project("alpha");
const beta = project("beta");
const plain = project("plain", { worktreeSupport: "unsupported" });

describe("superWorkspaceCandidates", () => {
  const projects = [
    project("super", { projectKey: SUPER_WORKSPACE_PROJECT_KEY }),
    alpha,
    plain,
    project("elsewhere", { serverId: "other-host" }),
    beta,
  ];

  it("offers the Git projects of the selected host only", () => {
    expect(
      superWorkspaceCandidates({
        projects,
        serverId: "host",
        selectedProject: alpha,
        selectedWorktreeSupport: "supported",
      }),
    ).toEqual([alpha, beta]);
  });

  it("follows the live status of the selected project over its recorded kind", () => {
    const withSelected = (
      selectedProject: HostProjectListItem,
      selectedWorktreeSupport: "supported" | "unsupported",
    ) =>
      superWorkspaceCandidates({
        projects,
        serverId: "host",
        selectedProject,
        selectedWorktreeSupport,
      });
    // Recorded as Git, but it has no commit to branch from.
    expect(withSelected(alpha, "unsupported")).toEqual([beta]);
    // Recorded as a plain directory before `git init`.
    expect(withSelected(plain, "supported")).toEqual([alpha, plain, beta]);
  });
});

describe("resolveSuperWorkspaceMembers", () => {
  const base = { candidates: [alpha, beta], serverId: "host", selectedProject: alpha };

  it("starts with the selected project when it can be a member", () => {
    expect(resolveSuperWorkspaceMembers({ ...base, pickedViewKeys: null })).toEqual([alpha]);
    expect(
      resolveSuperWorkspaceMembers({ ...base, selectedProject: plain, pickedViewKeys: null }),
    ).toEqual([]);
  });

  it("keeps the order of the picks and drops projects the host does not have", () => {
    expect(
      resolveSuperWorkspaceMembers({ ...base, pickedViewKeys: ["beta", "gone", "alpha"] }),
    ).toEqual([beta, alpha]);
    expect(resolveSuperWorkspaceMembers({ ...base, pickedViewKeys: ["gone"] })).toEqual([alpha]);
  });

  it("stays empty after the user removed every project", () => {
    expect(resolveSuperWorkspaceMembers({ ...base, pickedViewKeys: [] })).toEqual([]);
  });
});

describe("toggleSuperWorkspaceMember", () => {
  it("adds nothing to a full workspace but still removes", () => {
    const full = Array.from({ length: SUPER_WORKSPACE_MAX_PROJECTS }, (_, index) =>
      project(`p${index}`),
    );
    expect(toggleSuperWorkspaceMember(full, alpha)).toBe(full);
    expect(toggleSuperWorkspaceMember(full, full[0]!)).toHaveLength(full.length - 1);
  });
});

describe("useSuperWorkspaceProjects", () => {
  it("toggles projects and marks the picked options", () => {
    const projects = [alpha, beta, plain];
    const { result } = renderHook(() =>
      useSuperWorkspaceProjects({
        projects,
        serverId: "host",
        selectedProject: alpha,
        selectedWorktreeSupport: "supported",
      }),
    );
    expect(result.current.options.map((option) => option.label)).toEqual(["alpha", "beta"]);
    expect(result.current.isSelected("project:alpha")).toBe(true);
    expect(result.current.isSelected("project:beta")).toBe(false);

    act(() => void result.current.toggle("project:beta"));
    expect(result.current.members).toEqual([alpha, beta]);
    act(() => void result.current.toggle("project:alpha"));
    expect(result.current.members).toEqual([beta]);
    act(() => void result.current.toggle("project:beta"));
    expect(result.current.members).toEqual([]);
  });
});
