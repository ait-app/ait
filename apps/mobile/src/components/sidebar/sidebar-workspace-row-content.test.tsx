// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { Text, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import {
  resolveTrailingActionVisibility,
  SidebarWorkspaceRowContent,
  SidebarWorkspaceRowFrame,
  SidebarWorkspaceTrailingActionBase,
  SidebarWorkspaceTrailingActionOverlay,
  SidebarWorkspaceTrailingActionSlot,
} from "./sidebar-workspace-row-content";

const layout = vi.hoisted(() => ({ compact: false, trailing: false }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => layout.compact }));
vi.mock("@/components/workspace-hover-card", () => ({
  WorkspaceHoverCard: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock("@/components/sidebar/project-leading-visual", () => ({
  ProjectStatusIndicator: () => null,
}));
vi.mock("@/components/sidebar/workspace-meta-row", () => ({ WorkspaceMetaRow: () => null }));
vi.mock("@/components/sidebar/workspace-trailing", () => ({
  hasSidebarWorkspaceTrailing: () => layout.trailing,
}));
vi.mock("@/components/status-ring", () => ({ StatusRing: () => null }));
vi.mock("@/hooks/use-settings", () => ({ useAppSettings: () => ({ settings: {} }) }));
vi.mock("@/workspace-labels", () => ({ useWorkspaceLabelDefinitions: () => [] }));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [
    {
      serverId: "shared:first",
      connections: [{ type: "accountRelay", shareId: "first", sharePermission: "viewer" }],
    },
    {
      serverId: "shared:second",
      connections: [{ type: "accountRelay", shareId: "second", sharePermission: "collaborator" }],
    },
  ],
}));
vi.mock("@/runtime/hub-service-store", () => ({
  useHubServices: (
    select: (state: { snapshot: { shares: { shareId: string; permission: string }[] } }) => unknown,
  ) =>
    select({
      snapshot: {
        shares: [
          { shareId: "first", permission: "operate" },
          { shareId: "second", permission: "operate" },
        ],
      },
    }),
}));
vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);
beforeEach(() => {
  layout.compact = false;
  layout.trailing = false;
});

const workspace: SidebarWorkspaceEntry = {
  workspaceKey: "host:workspace",
  serverId: "host",
  workspaceId: "workspace",
  projectViewKey: "project",
  projectName: "project",
  projectKind: "git",
  workspaceKind: "worktree",
  name: "workspace",
  workspaceDirectory: "/project/workspace",
  workspaceDirectoryLabel: "workspace",
  title: null,
  currentBranch: null,
  statusBucket: "done",
  statusEnteredAt: null,
  archivingAt: null,
  diffStat: null,
  prHint: null,
  archiveHasUncommittedChanges: null,
  archiveUnpushedCommitCount: null,
  scripts: [],
  hasRunningScripts: false,
};

function Row({ id }: { id: string }) {
  return (
    <SidebarWorkspaceRowFrame workspace={workspace}>
      {({ isHovered, hoverHandlers, onContextMenuOpenChange }) => (
        <View {...hoverHandlers} testID={id}>
          <Text testID={`${id}-state`}>{isHovered ? "highlighted" : "idle"}</Text>
          <button onClick={() => onContextMenuOpenChange(true)}>open menu</button>
          <button onClick={() => onContextMenuOpenChange(false)}>close menu</button>
        </View>
      )}
    </SidebarWorkspaceRowFrame>
  );
}

function pointerEnter(element: HTMLElement, pointerType: string) {
  const event = new Event("pointerover", { bubbles: true });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  fireEvent(element, event);
}

describe("sidebar workspace hover", () => {
  it("does not leave multiple rows highlighted when fingers enter them", () => {
    const view = render(
      <>
        <Row id="first" />
        <Row id="second" />
      </>,
    );

    pointerEnter(view.getByTestId("first"), "touch");
    pointerEnter(view.getByTestId("second"), "touch");

    expect(view.getByTestId("first-state").textContent).toBe("idle");
    expect(view.getByTestId("second-state").textContent).toBe("idle");
  });

  it("keeps mouse hover feedback and clears it on leave", () => {
    const view = render(<Row id="row" />);
    const row = view.getByTestId("row");

    pointerEnter(row, "mouse");
    expect(view.getByTestId("row-state").textContent).toBe("highlighted");
    fireEvent.pointerOut(row);
    expect(view.getByTestId("row-state").textContent).toBe("idle");
  });

  it("does not show hover in the mobile sidebar, including after a layout change", () => {
    const view = render(<Row id="row" />);
    pointerEnter(view.getByTestId("row"), "mouse");
    expect(view.getByTestId("row-state").textContent).toBe("highlighted");

    layout.compact = true;
    view.rerender(<Row id="row" />);
    pointerEnter(view.getByTestId("row"), "mouse");
    expect(view.getByTestId("row-state").textContent).toBe("idle");

    layout.compact = false;
    view.rerender(<Row id="row" />);
    expect(view.getByTestId("row-state").textContent).toBe("idle");
  });

  it("clears hover when a context menu opens and keeps it cleared on close", () => {
    const view = render(<Row id="row" />);
    pointerEnter(view.getByTestId("row"), "mouse");
    expect(view.getByTestId("row-state").textContent).toBe("highlighted");

    fireEvent.click(view.getByText("open menu"));
    expect(view.getByTestId("row-state").textContent).toBe("idle");
    fireEvent.click(view.getByText("close menu"));
    expect(view.getByTestId("row-state").textContent).toBe("idle");
  });
});

describe("sidebar workspace status indicator", () => {
  function indicator(entry: Partial<SidebarWorkspaceEntry>, isLoading = false) {
    const view = render(
      <SidebarWorkspaceRowContent
        workspace={{ ...workspace, ...entry }}
        backdrop="surfaceSidebar"
        isHovered={false}
        isLoading={isLoading}
      />,
    );
    const found = view.container.querySelector('[data-testid^="workspace-status-indicator-"]');
    const testID = found?.getAttribute("data-testid");
    view.unmount();
    return testID;
  }

  it("marks only the workspace of the matching viewer grant as read-only", () => {
    const row = (serverId: string) => (
      <SidebarWorkspaceRowContent
        workspace={{ ...workspace, serverId }}
        backdrop="surfaceSidebar"
        isHovered={false}
        isLoading={false}
      />
    );
    const view = render(row("shared:first"));
    expect(view.queryByText("sharing.permission.viewer")).not.toBeNull();
    view.rerender(row("shared:second"));
    expect(view.queryByText("sharing.permission.viewer")).toBeNull();
    view.rerender(row("host"));
    expect(view.queryByText("sharing.permission.viewer")).toBeNull();
  });

  it("shows one indicator per status, a loading ring first", () => {
    expect(indicator({ statusBucket: "failed" }, true)).toBe("workspace-status-indicator-loading");
    expect(indicator({ statusBucket: "running" })).toBe("workspace-status-indicator-running");
    expect(indicator({ statusBucket: "needs_input" })).toBe(
      "workspace-status-indicator-needs_input",
    );
    expect(indicator({ statusBucket: "attention" })).toBe("workspace-status-indicator-attention");
    expect(indicator({ statusBucket: "done" })).toBe("workspace-status-indicator-done");
  });

  it("marks a failed workspace on its kind's icon, whatever the kind", () => {
    for (const workspaceKind of ["local_checkout", "worktree", "directory"] as const) {
      const view = render(
        <SidebarWorkspaceRowContent
          workspace={{ ...workspace, workspaceKind, statusBucket: "failed" }}
          backdrop="surfaceSidebar"
          isHovered
          isLoading={false}
        />,
      );
      const slot = view.getByTestId("workspace-status-indicator-failed");
      // The red dot sits over the kind icon.
      const dot = slot.lastElementChild as HTMLElement | null;
      expect(dot?.style.backgroundColor).toBeTruthy();
      expect(dot?.style.position).toBe("absolute");
      view.unmount();
    }
  });

  it("shows the row's shortcut number only when asked", () => {
    const view = render(
      <SidebarWorkspaceRowContent
        workspace={workspace}
        backdrop="surfaceSidebar"
        isHovered={false}
        isLoading={false}
        shortcutNumber={3}
        showShortcutBadge
      />,
    );
    expect(view.getByText("3")).toBeTruthy();

    view.rerender(
      <SidebarWorkspaceRowContent
        workspace={workspace}
        backdrop="surfaceSidebar"
        isHovered={false}
        isLoading={false}
        shortcutNumber={3}
      />,
    );
    expect(view.queryByText("3")).toBeNull();
  });
});

describe("sidebar workspace pin indicator", () => {
  const pinned = { ...workspace, pinnedAt: "2026-11-01T10:00:00.000Z" };
  const pinTestId = `sidebar-workspace-pin-indicator-${workspace.workspaceKey}`;

  it("marks a pinned row listed outside the Pinned section", () => {
    const view = render(
      <SidebarWorkspaceRowContent
        workspace={pinned}
        backdrop="surfaceSidebar"
        isHovered={false}
        isLoading={false}
      />,
    );
    expect(view.getByTestId(pinTestId)).toBeTruthy();
  });

  it("leaves the glyph off rows under the Pinned header", () => {
    const view = render(
      <SidebarWorkspaceRowContent
        workspace={pinned}
        backdrop="surfaceSidebar"
        isHovered={false}
        isLoading={false}
        inPinnedSection
      />,
    );
    expect(view.queryByTestId(pinTestId)).toBeNull();
  });
});

describe("sidebar workspace trailing actions", () => {
  const visibility = (input: Partial<Parameters<typeof resolveTrailingActionVisibility>[0]>) =>
    resolveTrailingActionVisibility({
      workspace,
      trailing: "diff" as Parameters<typeof resolveTrailingActionVisibility>[0]["trailing"],
      selected: true,
      isHovered: false,
      isTouchPlatform: false,
      showShortcut: false,
      ...input,
    });

  it("keeps trailing content under the kebab and scrim on a hovered desktop row", () => {
    layout.trailing = true;
    expect(visibility({ isHovered: true })).toEqual({
      trailingPresentation: "visible",
      showKebab: true,
      showScrim: true,
      reserveSlotWidth: true,
    });
    expect(visibility({ isHovered: true, showShortcut: true })).toEqual({
      trailingPresentation: "hidden",
      showKebab: false,
      showScrim: false,
      reserveSlotWidth: true,
    });
  });

  it("gives touch a permanent kebab without scrim or trailing content", () => {
    layout.trailing = true;
    expect(visibility({ isTouchPlatform: true })).toEqual({
      trailingPresentation: "absent",
      showKebab: true,
      showScrim: false,
      reserveSlotWidth: true,
    });
  });

  it("returns the width to the title on a desktop row with nothing trailing", () => {
    expect(visibility({})).toEqual({
      trailingPresentation: "absent",
      showKebab: false,
      showScrim: false,
      reserveSlotWidth: false,
    });
  });

  it("renders trailing content and the overlay only when they have something to show", () => {
    const view = render(
      <SidebarWorkspaceTrailingActionSlot reserveWidth>
        <SidebarWorkspaceTrailingActionBase presentation="absent">
          <Text>absent</Text>
        </SidebarWorkspaceTrailingActionBase>
        <SidebarWorkspaceTrailingActionBase presentation="hidden">
          <Text>hidden</Text>
        </SidebarWorkspaceTrailingActionBase>
        <SidebarWorkspaceTrailingActionOverlay visible={false}>
          <Text>closed overlay</Text>
        </SidebarWorkspaceTrailingActionOverlay>
        <SidebarWorkspaceTrailingActionOverlay visible scrimBackdrop="surfaceSidebarHover">
          <Text>kebab</Text>
        </SidebarWorkspaceTrailingActionOverlay>
      </SidebarWorkspaceTrailingActionSlot>,
    );

    expect(view.queryByText("absent")).toBeNull();
    expect(view.getByText("hidden")).toBeTruthy();
    expect(view.queryByText("closed overlay")).toBeNull();
    expect(view.getByText("kebab")).toBeTruthy();
    expect(view.getByTestId("sidebar-workspace-trailing-scrim")).toBeTruthy();
  });
});
