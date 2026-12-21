// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Dimensions, Text, type View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { i18n } from "@/i18n/i18next";
import { WorkspaceHoverCard, WorkspaceHoverCardGroup } from "./workspace-hover-card";

type Rect = { x: number; y: number; width: number; height: number };

const card = vi.hoisted(() => ({
  compact: false,
  hosts: [] as { serverId: string; label?: string }[],
  measured: undefined as ((rect: Rect) => void) | undefined,
  onLayout: undefined as
    | ((event: { nativeEvent: { layout: { width: number; height: number } } }) => void)
    | undefined,
  openExternalUrl: vi.fn(async () => {}),
  copyToClipboard: vi.fn(async () => {}),
}));

vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  isWeb: true,
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => card.compact }));
vi.mock("@/hooks/use-hover-safe-zone", () => ({ useHoverSafeZone: () => undefined }));
vi.mock("@/components/ui/menu/menu-anchor", () => ({
  measureElement: () => new Promise<Rect>((resolve) => (card.measured = resolve)),
}));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => card.hosts }));
vi.mock("@/utils/copy-to-clipboard", () => ({ copyToClipboard: card.copyToClipboard }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: card.openExternalUrl }));
vi.mock("@/git/pull-request-state-icon", () => ({
  PullRequestStateIcon: ({ state }: { state: string }) => <i data-testid={`pr-state-${state}`} />,
}));
vi.mock("@/git/forge-icon", () => ({
  ForgeBrandIcon: ({ iconKind }: { iconKind: string }) => <i data-testid={`forge-${iconKind}`} />,
}));
vi.mock("@/git/check-presentation.view", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/git/check-presentation.view")>()),
  CheckPresentationIcon: ({ presentation }: { presentation: string }) => (
    <i data-testid={`check-${presentation}`} />
  ),
}));
vi.mock("@/components/ui/floating", async () => {
  const { forwardRef } = await import("react");
  const { View: RNView } = await import("react-native");
  return {
    // The real surface positions itself from `frameStyle`; this one shows where it was put.
    FloatingSurface: forwardRef<
      View,
      React.ComponentProps<typeof RNView> & { frameStyle: { top: number; left: number } }
    >(function FloatingSurface(props, ref) {
      card.onLayout = props.onLayout as typeof card.onLayout;
      return (
        <div data-left={props.frameStyle.left} data-top={props.frameStyle.top} data-testid="frame">
          <RNView ref={ref} testID={props.testID} children={props.children} />
        </div>
      );
    }),
  };
});
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  ExternalLink: () => <i data-testid="external-link-icon" />,
}));

const workspace: SidebarWorkspaceEntry = {
  workspaceKey: "host:workspace",
  serverId: "host",
  workspaceId: "workspace",
  projectViewKey: "project",
  projectName: "project",
  projectKind: "git",
  workspaceKind: "worktree",
  name: "fix-login",
  workspaceDirectory: "/project/fix-login",
  workspaceDirectoryLabel: "~/project/fix-login",
  title: null,
  currentBranch: "fix-login",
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

type PrHint = NonNullable<SidebarWorkspaceEntry["prHint"]>;
const pr: PrHint = {
  url: "https://github.com/ait-app/ait/pull/42",
  number: 42,
  state: "open",
  forge: "github",
};
function check(status: string) {
  return { name: status, url: null, status } as NonNullable<PrHint["checks"]>[number];
}

function tree(entry: SidebarWorkspaceEntry, disabled = false) {
  return (
    <WorkspaceHoverCard workspace={entry} disabled={disabled}>
      <Text testID="trigger">row</Text>
    </WorkspaceHoverCard>
  );
}

function hover() {
  fireEvent(screen.getByTestId("trigger"), new Event("pointerover", { bubbles: true }));
}

function open(entry: SidebarWorkspaceEntry = workspace) {
  const view = render(tree(entry));
  hover();
  return view;
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  card.compact = false;
  card.hosts = [];
  card.measured = undefined;
  card.onLayout = undefined;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("workspace hover card", () => {
  it("opens on hover with what the row has no room for", () => {
    card.hosts = [{ serverId: "host", label: " Laptop " }];
    open({ ...workspace, diffStat: { additions: 12, deletions: 3 } });
    expect(screen.getByTestId("hover-card-workspace-name").textContent).toBe("fix-login");
    expect(screen.getByTestId("hover-card-workspace-host").textContent).toBe("Laptop");
    expect(screen.getByTestId("hover-card-workspace-branch").textContent).toBe("fix-login");
    expect(screen.getByTestId("hover-card-workspace-cwd").textContent).toBe("~/project/fix-login");
    expect(screen.getByTestId("workspace-hover-card").textContent).toContain("+12");
    expect(screen.getByTestId("workspace-hover-card").textContent).toContain("-3");
  });

  it("names the host by its id when it has no label, and copies the full path", () => {
    open();
    expect(screen.getByTestId("hover-card-workspace-host").textContent).toBe("host");
    fireEvent.click(screen.getByTestId("hover-card-workspace-cwd"));
    expect(card.copyToClipboard).toHaveBeenCalledWith("/project/fix-login");
  });

  it("is not shown on a phone, where there is no hover", () => {
    card.compact = true;
    render(tree(workspace));
    hover();
    expect(screen.queryByTestId("workspace-hover-card")).toBeNull();
    expect(screen.getByTestId("trigger")).toBeTruthy();
  });

  it("stays closed, and closes, while another interaction owns the row", () => {
    const view = render(tree(workspace, true));
    hover();
    expect(screen.queryByTestId("workspace-hover-card")).toBeNull();

    view.rerender(tree(workspace));
    hover();
    expect(screen.getByTestId("workspace-hover-card")).toBeTruthy();
    view.rerender(tree(workspace, true));
    expect(screen.queryByTestId("workspace-hover-card")).toBeNull();
  });

  it("closes shortly after the pointer leaves, unless it comes back", () => {
    vi.useFakeTimers();
    open();
    const leave = () =>
      fireEvent(screen.getByTestId("trigger"), new Event("pointerout", { bubbles: true }));

    leave();
    act(() => {
      vi.advanceTimersByTime(99); // virtual time
    });
    expect(screen.getByTestId("workspace-hover-card")).toBeTruthy();
    hover();
    act(() => {
      vi.advanceTimersByTime(500); // virtual time
    });
    expect(screen.getByTestId("workspace-hover-card")).toBeTruthy();

    leave();
    act(() => {
      vi.advanceTimersByTime(100); // virtual time
    });
    expect(screen.queryByTestId("workspace-hover-card")).toBeNull();
  });
});

describe("workspace hover card placement", () => {
  beforeEach(() => {
    vi.spyOn(Dimensions, "get").mockReturnValue({
      width: 1000,
      height: 600,
      scale: 1,
      fontScale: 1,
    });
  });

  async function place(trigger: Rect, size = { width: 260, height: 100 }) {
    open();
    const frame = () => {
      const element = screen.getByTestId("frame");
      return { left: Number(element.dataset.left), top: Number(element.dataset.top) };
    };
    // Kept off screen until both the row and the card have been measured.
    expect(frame()).toEqual({ left: -9999, top: -9999 });
    await act(async () => card.measured?.(trigger));
    expect(frame()).toEqual({ left: -9999, top: -9999 });
    act(() => card.onLayout?.({ nativeEvent: { layout: size } }));
    return frame();
  }

  it("sits just right of the row, level with its top", async () => {
    expect(await place({ x: 10, y: 20, width: 200, height: 30 })).toEqual({ left: 214, top: 20 });
  });

  it("flips to the left of a row too close to the right edge", async () => {
    expect(await place({ x: 800, y: 20, width: 150, height: 30 })).toEqual({ left: 536, top: 20 });
  });

  it("stays inside the window, with a margin, for a row at the bottom", async () => {
    expect(await place({ x: 10, y: 590, width: 200, height: 30 })).toEqual({ left: 214, top: 492 });
  });

  it("keeps the margin at the top and left when there is no room on either side", async () => {
    expect(
      await place({ x: 100, y: -40, width: 850, height: 30 }, { width: 260, height: 100 }),
    ).toEqual({ left: 8, top: 8 });
  });
});

describe("pull request in the hover card", () => {
  it("opens the pull request without pressing the row", () => {
    const onRowClick = vi.fn();
    render(
      // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- stands in for the row
      <div onClick={onRowClick}>{tree({ ...workspace, prHint: { ...pr, state: "merged" } })}</div>,
    );
    hover();
    const badge = screen.getByLabelText("Pull request #42");
    expect(badge.textContent).toBe("42");
    expect(screen.getByTestId("pr-state-merged")).toBeTruthy();

    fireEvent.pointerEnter(badge, { pointerType: "mouse" });
    expect(screen.getByTestId("external-link-icon")).toBeTruthy();
    expect(screen.queryByTestId("pr-state-merged")).toBeNull();
    fireEvent.pointerLeave(badge, { pointerType: "mouse" });
    expect(screen.getByTestId("pr-state-merged")).toBeTruthy();

    fireEvent.click(badge);
    expect(card.openExternalUrl).toHaveBeenCalledWith(pr.url);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("has no checks row for a pull request that reports none", () => {
    open({ ...workspace, prHint: { ...pr, checks: [] } });
    expect(screen.queryByText("Checks")).toBeNull();
  });

  it("counts the checks by outcome and opens the forge's checks page", () => {
    open({
      ...workspace,
      prHint: {
        ...pr,
        checks: [check("success"), check("success"), check("failure"), check("pending")],
      },
    });
    const row = screen.getByRole("link", { name: /Checks/ });
    expect(row.textContent).toBe("Checks211");
    // Only the outcomes that occurred get a pill.
    expect(
      Array.from(row.querySelectorAll('[data-testid^="check-"]'), (icon) =>
        icon.getAttribute("data-testid"),
      ),
    ).toEqual(["check-success", "check-failure", "check-pending"]);
    const label = row.getAttribute("aria-label") ?? "";
    expect(label).toContain("2");
    expect(label).toContain("Checks");

    expect(screen.getByTestId("forge-github")).toBeTruthy();
    fireEvent.pointerEnter(row, { pointerType: "mouse" });
    expect(screen.queryByTestId("forge-github")).toBeNull();
    expect(row.querySelector('[data-testid="external-link-icon"]')).toBeTruthy();

    fireEvent.click(row);
    expect(card.openExternalUrl).toHaveBeenCalledWith(`${pr.url}/checks`);
  });
});

describe("workspace hover cards in one group", () => {
  const other: SidebarWorkspaceEntry = {
    ...workspace,
    workspaceKey: "host:other",
    workspaceId: "other",
    name: "add-search",
  };

  function renderGroup() {
    render(
      <WorkspaceHoverCardGroup>
        <WorkspaceHoverCard workspace={workspace}>
          <Text testID="row-a">a</Text>
        </WorkspaceHoverCard>
        <WorkspaceHoverCard workspace={other}>
          <Text testID="row-b">b</Text>
        </WorkspaceHoverCard>
      </WorkspaceHoverCardGroup>,
    );
  }

  function pointer(testID: string, type: "pointerover" | "pointerout") {
    fireEvent(screen.getByTestId(testID), new Event(type, { bubbles: true }));
  }

  it("moves the one open card to the next row instead of opening a second", async () => {
    vi.useFakeTimers();
    vi.spyOn(Dimensions, "get").mockReturnValue({
      width: 1000,
      height: 600,
      scale: 1,
      fontScale: 1,
    });
    renderGroup();
    pointer("row-a", "pointerover");
    await act(async () => card.measured?.({ x: 10, y: 20, width: 200, height: 30 }));
    act(() => card.onLayout?.({ nativeEvent: { layout: { width: 260, height: 100 } } }));
    expect(screen.getByTestId("frame").dataset.top).toBe("20");

    pointer("row-a", "pointerout");
    pointer("row-b", "pointerover");
    expect(screen.getAllByTestId("workspace-hover-card")).toHaveLength(1);
    expect(screen.getByTestId("hover-card-workspace-name").textContent).toBe("add-search");

    await act(async () => card.measured?.({ x: 10, y: 50, width: 200, height: 30 }));
    expect(screen.getByTestId("frame").dataset.top).toBe("50");

    // Leaving the first row no longer closes the card that now belongs to the second.
    act(() => {
      vi.advanceTimersByTime(500); // virtual time
    });
    expect(screen.getByTestId("hover-card-workspace-name").textContent).toBe("add-search");

    pointer("row-b", "pointerout");
    act(() => {
      vi.advanceTimersByTime(100); // virtual time
    });
    expect(screen.queryByTestId("workspace-hover-card")).toBeNull();
  });
});
