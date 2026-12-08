// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidebarStateBucket } from "@/hooks/use-sidebar-workspaces-list";
import { WorkspaceHeaderBreadcrumb } from "./workspace-header-breadcrumb";

const status = vi.hoisted(() => ({
  bucket: null as SidebarStateBucket | null,
  requested: [] as Array<{ serverId: string; workspaceId: string }>,
}));

vi.mock("react-i18next", () => {
  const translation = { t: (key: string) => key };
  return { useTranslation: () => translation };
});
// The bucket is the sidebar's derivation; this stand-in reports which workspace was asked for.
vi.mock("@/hooks/use-sidebar-workspaces-list", () => ({
  useSidebarProjectStatusBucket: (input: {
    workspaces: Array<{ serverId: string; workspaceId: string }>;
  }) => {
    status.requested = input.workspaces.map(({ serverId, workspaceId }) => ({
      serverId,
      workspaceId,
    }));
    return status.bucket;
  },
}));

beforeEach(() => {
  vi.stubGlobal("React", React);
  status.bucket = null;
  status.requested = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("workspace header breadcrumb", () => {
  it("leads from the project to the workspace with a separator between them", () => {
    render(<WorkspaceHeaderBreadcrumb project="ait" workspace="fix-login" showProject />);

    const project = screen.getByTestId("workspace-header-subtitle");
    const separator = screen.getByTestId("workspace-header-breadcrumb-separator");
    const workspace = screen.getByTestId("workspace-header-title");
    expect(project.textContent).toBe("ait");
    expect(workspace.textContent).toBe("fix-login");
    expect(project.compareDocumentPosition(separator)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(separator.compareDocumentPosition(workspace)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("shows only the workspace when the project name would repeat it", () => {
    render(<WorkspaceHeaderBreadcrumb project="ait" workspace="ait" showProject={false} />);

    expect(screen.queryByTestId("workspace-header-subtitle")).toBeNull();
    expect(screen.queryByTestId("workspace-header-breadcrumb-separator")).toBeNull();
    expect(screen.getByTestId("workspace-header-title").textContent).toBe("ait");
  });

  it.each([
    ["running", "workspace.headerStatus.running"],
    ["needs_input", "workspace.headerStatus.needs_input"],
    ["failed", "workspace.headerStatus.failed"],
  ] as const)("follows the title with the workspace's %s status", (bucket, label) => {
    status.bucket = bucket;
    render(
      <WorkspaceHeaderBreadcrumb
        project="ait"
        workspace="fix-login"
        showProject
        serverId="host-1"
        workspaceId="ws-1"
      />,
    );

    const chip = screen.getByTestId("workspace-header-status");
    expect(chip.textContent).toBe(label);
    expect(screen.getByTestId("workspace-header-title").compareDocumentPosition(chip)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(status.requested).toEqual([{ serverId: "host-1", workspaceId: "ws-1" }]);
  });

  it.each(["attention", "done", null] as const)("shows no status for %s", (bucket) => {
    status.bucket = bucket;
    render(
      <WorkspaceHeaderBreadcrumb
        project="ait"
        workspace="fix-login"
        showProject
        serverId="host-1"
        workspaceId="ws-1"
      />,
    );

    expect(screen.queryByTestId("workspace-header-status")).toBeNull();
  });

  it("shows no status without the workspace's identity", () => {
    status.bucket = "running";
    render(<WorkspaceHeaderBreadcrumb project="ait" workspace="fix-login" showProject />);

    expect(screen.queryByTestId("workspace-header-status")).toBeNull();
  });
});
