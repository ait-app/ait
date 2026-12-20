import { afterEach, describe, expect, it } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import {
  getCurrentProjectRemoveReadiness,
  getProjectRemoveReadiness,
  removeProjectFromHosts,
  type ProjectRemoveProject,
} from "./project-remove";

const project: ProjectRemoveProject = {
  hosts: [
    { serverId: "host-a", projectId: "prj_host_a" },
    { serverId: "host-b", projectId: "prj_host_b" },
  ],
};

function createProjectRemoveClient() {
  const removedProjectKeys: string[] = [];
  return {
    removedProjectKeys,
    client: {
      async removeProject(projectKey: string): Promise<{ removedWorkspaceIds: string[] }> {
        removedProjectKeys.push(projectKey);
        return { removedWorkspaceIds: [] };
      },
    },
  };
}

describe("project remove policy", () => {
  it("requires every host to support project removal", () => {
    const readiness = getProjectRemoveReadiness({
      project,
      supportsProjectRemove: (serverId) => serverId === "host-a",
    });

    expect(readiness).toEqual({
      kind: "needs_host_update",
      serverIds: ["host-b"],
    });
  });

  it("removes the project from every participating host", async () => {
    const hostA = createProjectRemoveClient();
    const hostB = createProjectRemoveClient();
    const readiness = getProjectRemoveReadiness({
      project,
      supportsProjectRemove: () => true,
    });

    expect(readiness).toEqual({
      kind: "ready",
      targets: [
        { serverId: "host-a", projectId: "prj_host_a" },
        { serverId: "host-b", projectId: "prj_host_b" },
      ],
    });

    const outcome = await removeProjectFromHosts({
      targets: readiness.kind === "ready" ? readiness.targets : [],
      getClient: (serverId) => {
        if (serverId === "host-a") return hostA.client;
        if (serverId === "host-b") return hostB.client;
        return null;
      },
    });

    expect(outcome).toEqual({ kind: "removed", serverIds: ["host-a", "host-b"] });
    expect(hostA.removedProjectKeys).toEqual(["prj_host_a"]);
    expect(hostB.removedProjectKeys).toEqual(["prj_host_b"]);
  });

  it("reports disconnected hosts before sending any remove request", async () => {
    const hostA = createProjectRemoveClient();

    const outcome = await removeProjectFromHosts({
      targets: [
        { serverId: "host-a", projectId: "prj_host_a" },
        { serverId: "host-b", projectId: "prj_host_b" },
      ],
      getClient: (serverId) => (serverId === "host-a" ? hostA.client : null),
    });

    expect(outcome).toEqual({ kind: "host_disconnected", serverIds: ["host-b"] });
    expect(hostA.removedProjectKeys).toEqual([]);
  });
});

describe("project remove against live hosts", () => {
  afterEach(() => {
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  });

  it("checks each host's advertised support in the session store", () => {
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        "host-a": { serverInfo: { features: { projectRemove: true } } },
        "host-b": { serverInfo: { features: {} } },
      } as unknown as typeof state.sessions,
    }));

    expect(getCurrentProjectRemoveReadiness(project)).toEqual({
      kind: "needs_host_update",
      serverIds: ["host-b"],
    });
  });

  it("names the hosts whose remove request failed, with the first reason given", async () => {
    const hostA = createProjectRemoveClient();
    const outcome = await removeProjectFromHosts({
      targets: project.hosts,
      getClient: (serverId) =>
        serverId === "host-a"
          ? hostA.client
          : {
              removeProject: async () => {
                throw new Error("project is busy");
              },
            },
    });

    expect(outcome).toEqual({
      kind: "failed",
      serverIds: ["host-b"],
      reason: "project is busy",
    });
    expect(hostA.removedProjectKeys).toEqual(["prj_host_a"]);
  });
});
