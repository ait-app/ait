// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveProjectIconLookup } from "./icon-cache";
import type { ProjectIconTarget } from "./icon-target";
import { useProjectIcons } from "./icons";

const host = vi.hoisted(() => ({
  getProjectIcon: vi.fn(async (projectId: string) => ({
    requestId: projectId,
    icon:
      projectId === "project-none" ? null : { data: `${projectId}-data`, mimeType: "image/png" },
  })),
}));

vi.mock("@/projects/icon-cache-storage", () => ({
  projectIconCacheStorage: { getItem: async () => null, setItem: async () => undefined },
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeatureAvailabilityMap: (serverIds: string[]) =>
    new Map(serverIds.map((serverId) => [serverId, true])),
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => ({ getProjectIcon: host.getProjectIcon }),
    getSnapshot: () => ({}),
  }),
  isHostRuntimeConnected: () => true,
}));

describe("project icon lookup", () => {
  const target = {
    projectId: "prj_host_local",
    iconWorkingDir: "/projects/paseo",
  };

  it("uses the host-local project ID with custom-icon-capable daemons", () => {
    expect(resolveProjectIconLookup(target, true)).toEqual({
      kind: "project",
      projectId: "prj_host_local",
    });
  });

  it("uses the project directory with legacy daemons", () => {
    expect(resolveProjectIconLookup(target, false)).toEqual({
      kind: "legacy",
      cwd: "/projects/paseo",
    });
  });

  it("waits while custom-icon capability is unknown", () => {
    expect(resolveProjectIconLookup(target, null)).toBeNull();
  });
});

describe("useProjectIcons", () => {
  afterEach(() => {
    cleanup();
    host.getProjectIcon.mockClear();
  });

  function project(
    projectViewKey: string,
    projectId: string,
    overrides: Partial<ProjectIconTarget> = {},
  ): ProjectIconTarget {
    return {
      projectViewKey,
      serverId: "host-a",
      projectId,
      iconWorkingDir: `/${projectId}`,
      iconRevision: `${projectId}-revision`,
      ...overrides,
    };
  }

  function createWrapper() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return function Wrapper({ children }: { children: ReactNode }) {
      return createElement(QueryClientProvider, { client }, children);
    };
  }

  it("maps every project view to its icon data URI, sharing one request per project", async () => {
    const projects = [
      project("view-1", "project-1"),
      project("view-1-again", "project-1"),
      project("view-none", "project-none"),
      project("view-no-dir", "project-no-dir", { iconWorkingDir: "  " }),
    ];

    const { result } = renderHook(() => useProjectIcons({ projects }), {
      wrapper: createWrapper(),
    });

    await waitFor(() =>
      expect(result.current.get("view-1")).toBe("data:image/png;base64,project-1-data"),
    );
    expect(result.current.get("view-1-again")).toBe("data:image/png;base64,project-1-data");
    expect(result.current.get("view-none")).toBeNull();
    expect(result.current.get("view-no-dir")).toBeNull();
    expect(host.getProjectIcon.mock.calls.map(([projectId]) => projectId).sort()).toEqual([
      "project-1",
      "project-none",
    ]);
  });

  it("keeps the same map while icon data is unchanged", async () => {
    const projects = [project("view-2", "project-2")];
    const { result, rerender } = renderHook(() => useProjectIcons({ projects }), {
      wrapper: createWrapper(),
    });
    await waitFor(() => expect(result.current.get("view-2")).not.toBeNull());
    const first = result.current;

    rerender();

    expect(result.current).toBe(first);
  });
});
