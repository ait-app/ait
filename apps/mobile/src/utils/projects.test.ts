import { describe, expect, test } from "vitest";
import { SUPER_WORKSPACE_PROJECT_KEY } from "@ait/protocol/super-workspace";
import { createProjectViewKey } from "@/projects/workspace-structure";
import type { ProjectDescriptor, WorkspaceDescriptor } from "@/stores/session-store";
import { buildProjects, getProjectSummaryForHostProject } from "./projects";

function descriptor(
  id: string,
  key: string,
  root: string,
  iconRevision?: string,
): ProjectDescriptor {
  return {
    projectId: id,
    projectKey: key,
    projectDisplayName: "acme/app",
    projectCustomName: null,
    projectIconRevision: iconRevision,
    projectRootPath: root,
    projectKind: "git",
  };
}

function workspace(id: string, projectId: string, root: string): WorkspaceDescriptor {
  return {
    id,
    projectId,
    projectDisplayName: "acme/app",
    projectCustomName: null,
    projectRootPath: root,
    workspaceDirectory: root,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: "main",
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

describe("buildProjects", () => {
  test("reports each host project's kind before any workspace or Git status exists", () => {
    const result = buildProjects({
      hosts: [
        {
          serverId: "host-a",
          serverName: "Host A",
          isOnline: true,
          projects: [
            descriptor("prj_git", "git-key", "/a/app"),
            { ...descriptor("prj_plain", "plain-key", "/a/notes"), projectKind: "non_git" },
          ],
          workspaces: [workspace("ws-a", "prj_git", "/a/app")],
        },
      ],
    });

    expect(
      result.projects.flatMap((project) =>
        project.hosts.map((host) => [host.projectId, host.projectKind]),
      ),
    ).toEqual([
      ["prj_git", "git"],
      ["prj_plain", "non_git"],
    ]);
  });

  test("lists the super workspace project first, and only while it holds a workspace", () => {
    const named = (id: string, key: string, name: string) => ({
      ...descriptor(id, key, `/${id}`),
      projectDisplayName: name,
    });
    const projectKeys = (workspaces: WorkspaceDescriptor[]) =>
      buildProjects({
        hosts: [
          {
            serverId: "host-a",
            serverName: "Host A",
            isOnline: true,
            projects: [
              named("prj_a", "a", "Alpha"),
              named("prj_super", SUPER_WORKSPACE_PROJECT_KEY, "Super Workspaces"),
            ],
            workspaces,
          },
        ],
      }).projects.map((project) => project.projectKey);

    expect(projectKeys([workspace("ws-super", "prj_super", "/data/worktrees/super")])).toEqual([
      SUPER_WORKSPACE_PROJECT_KEY,
      "a",
    ]);
    expect(projectKeys([])).toEqual(["a"]);
  });

  test("uses the grouped project list while retaining each host project id", () => {
    const key = "remote:github.com/acme/app";
    const result = buildProjects({
      hosts: [
        {
          serverId: "host-a",
          serverName: "Host A",
          isOnline: true,
          projects: [descriptor("prj_a", key, "/a/app", "revision-a")],
          workspaces: [workspace("ws-a", "prj_a", "/a/app")],
        },
        {
          serverId: "host-b",
          serverName: "Host B",
          isOnline: false,
          projects: [descriptor("prj_b", key, "/b/app", "revision-b")],
          workspaces: [workspace("ws-b", "prj_b", "/b/app")],
        },
      ],
    });

    expect(result.projects).toEqual([
      expect.objectContaining({
        viewKey: createProjectViewKey({ kind: "equivalence", projectKey: key }),
        hosts: [
          expect.objectContaining({
            serverId: "host-a",
            projectId: "prj_a",
            iconRevision: "revision-a",
          }),
          expect.objectContaining({
            serverId: "host-b",
            projectId: "prj_b",
            iconRevision: "revision-b",
          }),
        ],
      }),
    ]);
  });

  test("includes a project with no workspaces", () => {
    const result = buildProjects({
      hosts: [
        {
          serverId: "host-a",
          serverName: "Host A",
          isOnline: true,
          projects: [descriptor("prj_a", "local-a", "/a/app")],
          workspaces: [],
        },
      ],
    });

    expect(result.projects[0]).toMatchObject({
      hosts: [{ projectId: "prj_a", repoRoot: "/a/app", workspaces: [] }],
    });
  });

  test("keeps a new project's own root when it has not created a workspace", () => {
    const result = buildProjects({
      hosts: [
        {
          serverId: "host-a",
          serverName: "Host A",
          isOnline: true,
          projects: [descriptor("prj_a", "local-a", "/a/new-project")],
          workspaces: [],
        },
      ],
    });

    expect(result.projects[0]?.hosts[0]?.repoRoot).toBe("/a/new-project");
  });

  test("looks up a grouped project by host-local identity", () => {
    const project = buildProjects({
      hosts: [
        {
          serverId: "host-a",
          serverName: "Host A",
          isOnline: true,
          projects: [descriptor("prj_a", "shared", "/a/app")],
          workspaces: [],
        },
      ],
    }).projects[0];

    expect(getProjectSummaryForHostProject(project ? [project] : [], "host-a", "prj_a")).toBe(
      project,
    );
  });
});

describe("workspace change request number", () => {
  function summarize(overrides: Partial<WorkspaceDescriptor>) {
    const result = buildProjects({
      hosts: [
        {
          serverId: "host-a",
          serverName: "Host A",
          isOnline: true,
          projects: [descriptor("prj_a", "shared", "/a/app")],
          workspaces: [{ ...workspace("ws-a", "prj_a", "/a/app"), ...overrides }],
        },
      ],
    });
    return result.projects[0]?.hosts[0]?.workspaces[0]?.changeRequestNumber;
  }

  const pullRequest = {
    url: "https://github.com/acme/app/pull/42",
    title: "Refactor payments",
    state: "open",
    baseRefName: "main",
    headRefName: "feature/checkout",
    isMerged: false,
  };

  test("prefers the number the daemon sent over parsing the url", () => {
    expect(
      summarize({
        // The url says 999, the authoritative field says 42 — the field wins.
        githubRuntime: {
          pullRequest: { ...pullRequest, number: 42, url: "https://example.test/pull/999" },
        },
        forge: "github",
      }),
    ).toBe(42);
  });

  test("falls back to the url when the daemon omits the number", () => {
    expect(summarize({ githubRuntime: { pullRequest }, forge: "github" })).toBe(42);
  });

  test("parses a gitlab merge request url", () => {
    expect(
      summarize({
        githubRuntime: {
          pullRequest: { ...pullRequest, url: "https://gitlab.com/acme/app/-/merge_requests/7" },
        },
        forge: "gitlab",
      }),
    ).toBe(7);
  });

  test("resolves the number when an old daemon omits the forge", () => {
    expect(summarize({ githubRuntime: { pullRequest: { ...pullRequest, number: 42 } } })).toBe(42);
  });

  test("is null when the workspace has no pull request", () => {
    expect(summarize({})).toBeNull();
    expect(summarize({ githubRuntime: { pullRequest: null } })).toBeNull();
  });

  test("is null when the number is absent and the url is unparseable", () => {
    expect(
      summarize({
        githubRuntime: { pullRequest: { ...pullRequest, url: "not-a-url" } },
        forge: "github",
      }),
    ).toBeNull();
  });
});

describe("buildProjects ordering and names", () => {
  const key = "remote:github.com/acme/app";

  test("orders hosts by name, then id, and adopts a later host's custom name", () => {
    const named = { ...descriptor("prj_c", key, "/c/app"), projectCustomName: "Acme App" };
    const result = buildProjects({
      hosts: [
        {
          serverId: "host-b",
          serverName: "Laptop",
          isOnline: true,
          projects: [descriptor("prj_b", key, "/b/app")],
          workspaces: [],
        },
        {
          serverId: "host-a",
          serverName: "Laptop",
          isOnline: true,
          projects: [named],
          workspaces: [],
        },
      ],
    });

    expect(result.projects).toHaveLength(1);
    expect(result.projects[0]).toMatchObject({
      projectName: "acme/app",
      projectCustomName: "Acme App",
    });
    expect(result.projects[0]?.hosts.map((host) => host.serverId)).toEqual(["host-a", "host-b"]);
  });

  test("sorts projects by name and then by view key", () => {
    const project = (id: string, projectKey: string, name: string) => ({
      ...descriptor(id, projectKey, `/${id}`),
      projectDisplayName: name,
    });
    const result = buildProjects({
      hosts: [
        {
          serverId: "host",
          serverName: "Host",
          isOnline: true,
          projects: [
            project("prj_z", "remote:z", "zeta"),
            project("prj_a2", "remote:a2", "alpha"),
            project("prj_a1", "remote:a1", "alpha"),
          ],
          workspaces: [],
        },
      ],
    });

    expect(result.projects.map((entry) => entry.projectName)).toEqual(["alpha", "alpha", "zeta"]);
    const [first, second] = result.projects;
    expect(first!.viewKey.localeCompare(second!.viewKey)).toBeLessThan(0);
  });
});
