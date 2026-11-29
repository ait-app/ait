/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setPanelInstanceAttributes } from "@/panels/panel-instance-attributes";
import type { WorkspacePaneContentModel } from "@/screens/workspace/workspace-pane-content";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { WorkspacePanelHost } from "./workspace-panel-host";

vi.mock("@/components/retained-panel", () => ({
  RetainedPanel: ({ active, children }: { active: boolean; children: ReactNode }) => (
    <div data-testid="retained-panel" data-active={String(active)}>
      {children}
    </div>
  ),
}));

vi.mock("@/screens/workspace/workspace-pane-content", () => ({
  WorkspacePaneContent: ({
    content,
    isWorkspaceFocused,
    isPaneFocused,
    onFocusPane,
  }: {
    content: { key: string };
    isWorkspaceFocused: boolean;
    isPaneFocused: boolean;
    onFocusPane?: () => void;
  }) => (
    <button
      type="button"
      data-testid={`panel-${content.key}`}
      data-workspace-focused={String(isWorkspaceFocused)}
      data-pane-focused={String(isPaneFocused)}
      data-can-focus={String(onFocusPane !== undefined)}
      onClick={onFocusPane}
    />
  ),
}));

const SERVER_ID = "server-1";
const WORKSPACE_ID = "ws-1";

function tab(tabId: string, target: WorkspaceTabTarget = { kind: "notebook" }) {
  return { key: tabId, tabId, kind: target.kind, target } satisfies WorkspaceTabDescriptor;
}

interface HostOptions {
  tabs: WorkspaceTabDescriptor[];
  activeTabId: string | null;
  isPaneFocused?: boolean;
  isWorkspaceFocused?: boolean;
  onFocusPane?: (paneId: string) => void;
}

function setup(initial: HostOptions) {
  const buildPaneContentModel = vi.fn(
    (input: { paneId: string; tab: WorkspaceTabDescriptor }): WorkspacePaneContentModel => ({
      key: input.tab.tabId,
      Component: () => null,
      paneContextValue: {} as WorkspacePaneContentModel["paneContextValue"],
    }),
  );
  const build = (options: HostOptions) => (
    <WorkspacePanelHost
      paneId="pane-1"
      tabs={options.tabs}
      activeTabId={options.activeTabId}
      normalizedServerId={SERVER_ID}
      normalizedWorkspaceId={WORKSPACE_ID}
      isWorkspaceFocused={options.isWorkspaceFocused ?? true}
      isPaneFocused={options.isPaneFocused ?? true}
      onFocusPane={options.onFocusPane}
      buildPaneContentModel={buildPaneContentModel}
    />
  );
  const view = render(build(initial));
  return { buildPaneContentModel, rerender: (next: HostOptions) => view.rerender(build(next)) };
}

function mounted(): string[] {
  return screen
    .getAllByTestId(/^panel-/)
    .map((panel) => panel.getAttribute("data-testid")?.replace("panel-", "") ?? "");
}

function isVisible(tabId: string): boolean {
  return (
    screen
      .getByTestId(`panel-${tabId}`)
      .closest("[data-testid='retained-panel']")
      ?.getAttribute("data-active") === "true"
  );
}

const modifiedTabIds: string[] = [];

function markModified(tabId: string): void {
  modifiedTabIds.push(tabId);
  act(() => {
    setPanelInstanceAttributes(
      { serverId: SERVER_ID, workspaceId: WORKSPACE_ID, tabId },
      { modified: true },
    );
  });
}

afterEach(() => {
  cleanup();
  for (const tabId of modifiedTabIds.splice(0)) {
    setPanelInstanceAttributes(
      { serverId: SERVER_ID, workspaceId: WORKSPACE_ID, tabId },
      { modified: false },
    );
  }
});

describe("WorkspacePanelHost", () => {
  it("mounts only the active tab at first and builds its content for this pane", () => {
    const tabs = [tab("a"), tab("b"), tab("c")];
    const { buildPaneContentModel } = setup({ tabs, activeTabId: "b" });

    expect(mounted()).toEqual(["b"]);
    expect(isVisible("b")).toBe(true);
    expect(buildPaneContentModel).toHaveBeenCalledWith({ paneId: "pane-1", tab: tabs[1] });
    expect(screen.getByTestId("panel-b").getAttribute("data-pane-focused")).toBe("true");
  });

  it("keeps recently visited tabs mounted but hidden, in tab order, up to three", () => {
    const tabs = [tab("a"), tab("b"), tab("c"), tab("d")];
    const view = setup({ tabs, activeTabId: "a" });

    view.rerender({ tabs, activeTabId: "c" });
    expect(mounted()).toEqual(["a", "c"]);
    expect(isVisible("c")).toBe(true);
    expect(isVisible("a")).toBe(false);
    expect(screen.getByTestId("panel-a").getAttribute("data-pane-focused")).toBe("false");

    view.rerender({ tabs, activeTabId: "d" });
    view.rerender({ tabs, activeTabId: "b" });
    // "a" was visited longest ago and makes room.
    expect(mounted()).toEqual(["b", "c", "d"]);
  });

  it("keeps a modified tab mounted beyond the cap so its edits survive", () => {
    const tabs = [tab("a"), tab("b"), tab("c"), tab("d")];
    const view = setup({ tabs, activeTabId: "a" });
    markModified("a");

    view.rerender({ tabs, activeTabId: "b" });
    view.rerender({ tabs, activeTabId: "c" });
    view.rerender({ tabs, activeTabId: "d" });

    expect(mounted()).toContain("a");
    expect(mounted()).toContain("d");
  });

  it("unmounts the panel of a tab that closed", () => {
    const tabs = [tab("a"), tab("b")];
    const view = setup({ tabs, activeTabId: "a" });
    view.rerender({ tabs, activeTabId: "b" });
    expect(mounted()).toEqual(["a", "b"]);

    view.rerender({ tabs: [tabs[1]], activeTabId: "b" });

    expect(mounted()).toEqual(["b"]);
  });

  it("renders nothing when the pane has no active tab", () => {
    setup({ tabs: [tab("a")], activeTabId: null });

    expect(screen.queryByTestId(/^panel-/)).toBeNull();
  });

  it("makes the visible panel interactive only while its pane has focus", () => {
    const tabs = [tab("a")];
    const view = setup({ tabs, activeTabId: "a", isPaneFocused: false, isWorkspaceFocused: false });

    expect(screen.getByTestId("panel-a").getAttribute("data-pane-focused")).toBe("false");
    expect(screen.getByTestId("panel-a").getAttribute("data-workspace-focused")).toBe("false");

    view.rerender({ tabs, activeTabId: "a", isPaneFocused: true, isWorkspaceFocused: true });
    expect(screen.getByTestId("panel-a").getAttribute("data-pane-focused")).toBe("true");
  });

  it("lets a panel focus its pane, when the owner supports that", () => {
    const onFocusPane = vi.fn();
    const tabs = [tab("a")];
    const view = setup({ tabs, activeTabId: "a", onFocusPane });

    fireEvent.click(screen.getByTestId("panel-a"));
    expect(onFocusPane).toHaveBeenCalledWith("pane-1");

    view.rerender({ tabs, activeTabId: "a" });
    expect(screen.getByTestId("panel-a").getAttribute("data-can-focus")).toBe("false");
  });

  it("rebuilds a panel's content only when its tab actually changes", () => {
    const file = tab("a", { kind: "file", path: "/repo/app/a.ts" });
    const view = setup({ tabs: [file], activeTabId: "a" });
    expect(view.buildPaneContentModel).toHaveBeenCalledTimes(1);

    // The layout hands over fresh descriptor objects on every change elsewhere.
    view.rerender({
      tabs: [tab("a", { kind: "file", path: "/repo/app/a.ts" })],
      activeTabId: "a",
    });
    expect(view.buildPaneContentModel).toHaveBeenCalledTimes(1);

    const retargeted = tab("a", { kind: "file", path: "/repo/app/b.ts" });
    view.rerender({ tabs: [retargeted], activeTabId: "a" });
    expect(view.buildPaneContentModel).toHaveBeenCalledTimes(2);
    expect(view.buildPaneContentModel).toHaveBeenLastCalledWith({
      paneId: "pane-1",
      tab: retargeted,
    });
  });
});
