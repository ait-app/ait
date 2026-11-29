/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaseoSubagentRow, ProviderSubagentRow, SubagentRow } from "./select";
import { SubagentsTrack, type SubagentsTrackProps } from "./track";

const fixture = vi.hoisted(() => ({
  compact: false,
  facts: {} as Record<string, string>,
  hosts: [{ serverId: "remote", label: "Build box" }],
}));

vi.mock("react-i18next", () => {
  const translation = {
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
  };
  return { useTranslation: () => translation };
});
// The composer's track chrome, reduced to the props the subagents track drives. A row is
// "active" while the pointer is over it, as the real row reports.
vi.mock("@/composer/tracks", async () => {
  const { createElement, useState } = await import("react");
  return {
    ComposerTrackPill: (props: {
      testID: string;
      segments: { bucket: string | null; text: string }[];
      accessibilityLabel: string;
      panelTitle: string;
      children: ReactNode;
    }) =>
      createElement(
        "section",
        {
          "data-testid": props.testID,
          "aria-label": props.accessibilityLabel,
          "data-panel-title": props.panelTitle,
          "data-segments": JSON.stringify(props.segments),
        },
        props.children,
      ),
    ComposerTrackActions: (props: { divided: boolean; children: ReactNode }) =>
      createElement(
        "div",
        { "data-testid": "track-actions", "data-divided": String(props.divided) },
        props.children,
      ),
    ComposerTrackRow: (props: {
      accessibilityLabel: string;
      testID: string;
      disabled?: boolean;
      closeOnSelect: boolean;
      onPress: () => void;
      children: (state: { active: boolean }) => ReactNode;
    }) => {
      const [active, setActive] = useState(false);
      return createElement(
        "div",
        {
          role: "button",
          "data-testid": props.testID,
          "aria-label": props.accessibilityLabel,
          "aria-disabled": String(props.disabled === true),
          "data-close-on-select": String(props.closeOnSelect),
          onClick: props.disabled ? undefined : props.onPress,
          onMouseEnter: () => setActive(true),
          onMouseLeave: () => setActive(false),
        },
        props.children({ active }),
      );
    },
  };
});
vi.mock("@/components/provider-icons", () => ({ getProviderIcon: () => () => null }));
vi.mock("@/components/ui/pane-content-toolbar", () => ({
  paneContentToolbarIconSize: () => 14,
  ToolbarButton: (props: { label: string; onPress: () => void; testID: string }) => (
    <button
      data-testid={props.testID}
      aria-label={props.label}
      onClick={(event) => {
        event.stopPropagation();
        props.onPress();
      }}
    />
  ),
}));
vi.mock("@/screens/workspace/workspace-tab-icon", () => ({
  WorkspaceTabIcon: (props: {
    presentation: { key: string; statusBucket: string | null };
    backdrop: string;
  }) => (
    <i
      data-testid={`icon-${props.presentation.key}`}
      data-status={String(props.presentation.statusBucket)}
      data-backdrop={props.backdrop}
    />
  ),
}));
vi.mock("@/panels/agent-facts-line", () => ({
  useAgentFactsLine: (serverId: string, agentId: string) =>
    fixture.facts[`${serverId}:${agentId}`] ?? null,
}));
vi.mock("@/panels/panel-manifest", () => ({
  getPanelManifest: () => ({ showCloseButton: true }),
}));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => fixture.hosts }));
vi.mock("./native-controls", () => ({
  NativeSubagentControls: (props: { serverId: string; row: SubagentRow; compact: boolean }) => (
    <i
      data-testid={`native-controls-${props.row.id}`}
      data-server={props.serverId}
      data-compact={String(props.compact)}
    />
  ),
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => fixture.compact,
}));

function paseoRow(overrides: Partial<PaseoSubagentRow> = {}): PaseoSubagentRow {
  return {
    kind: "paseo",
    id: "child-1",
    serverId: "host",
    provider: "claude",
    title: "Write the tests",
    description: null,
    subtitle: null,
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    requiresAttention: false,
    createdAt: new Date("2026-04-20T00:00:00.000Z"),
    ...overrides,
  } as PaseoSubagentRow;
}

function providerRow(overrides: Partial<ProviderSubagentRow> = {}): ProviderSubagentRow {
  return {
    kind: "provider",
    id: "task-1",
    serverId: "host",
    parentAgentId: "parent",
    provider: "claude",
    title: "Explore",
    description: "Map the stream package",
    subtitle: null,
    status: "running",
    requiresAttention: false,
    createdAt: new Date("2026-04-20T00:00:00.000Z"),
    ...overrides,
  } as ProviderSubagentRow;
}

function mount(overrides: Partial<SubagentsTrackProps> = {}) {
  const props = {
    onOpenSubagent: vi.fn<SubagentsTrackProps["onOpenSubagent"]>(),
    onOpenProviderSubagent: vi.fn<SubagentsTrackProps["onOpenProviderSubagent"]>(),
    onArchiveSubagent: vi.fn<SubagentsTrackProps["onArchiveSubagent"]>(),
  };
  const view = render(
    <SubagentsTrack
      serverId="host"
      rows={[paseoRow()]}
      opensInSheet={() => false}
      {...props}
      {...overrides}
    />,
  );
  return { ...view, props };
}

function row(id: string): HTMLElement {
  return screen.getByTestId(`subagents-track-row-${id}`);
}

/** The cluster that holds a row's archive and detach buttons. */
function actionCluster(id: string): HTMLElement | null {
  const button =
    screen.queryByTestId(`subagents-track-archive-${id}`) ??
    screen.queryByTestId(`subagents-track-detach-${id}`);
  return button?.parentElement ?? null;
}

beforeEach(() => {
  fixture.compact = false;
  fixture.facts = {};
});

afterEach(cleanup);

describe("SubagentsTrack pill", () => {
  it("renders nothing without children or a bulk archive in progress", () => {
    const { container } = mount({ rows: [] });
    expect(container.childElementCount).toBe(0);
  });

  it("summarises what the children are doing, one segment per state present", () => {
    mount({
      rows: [
        paseoRow({ id: "a", turn: { phase: "open" } as PaseoSubagentRow["turn"] }),
        providerRow({ id: "b", status: "running" }),
        paseoRow({ id: "c", status: "error" }),
        paseoRow({ id: "d" }),
      ],
    });

    const header = screen.getByTestId("subagents-track-header");
    expect(header.dataset.panelTitle).toBe("subagents.title");
    expect(JSON.parse(header.dataset.segments ?? "[]")).toEqual([
      { bucket: "failed", text: 'subagents.pillLabelFailed {"count":1}' },
      { bucket: "running", text: 'subagents.pillLabelWorking {"count":2}' },
    ]);
    expect(header.getAttribute("aria-label")).toBe(
      'subagents.pillLabelFailed {"count":1}, subagents.pillLabelWorking {"count":2}',
    );
  });

  it("names what it opens once every child is done", () => {
    mount({ rows: [paseoRow({ id: "a" }), paseoRow({ id: "b" })] });

    expect(screen.getByTestId("subagents-track-header").getAttribute("aria-label")).toBe(
      'subagents.pillLabelMany {"count":2}',
    );
  });
});

describe("SubagentsTrack rows", () => {
  it("names a managed child by its title and shows its facts line", () => {
    fixture.facts["host:child-1"] = "claude · 2m";
    mount();

    expect(row("child-1").getAttribute("aria-label")).toBe("Write the tests");
    expect(row("child-1").textContent).toContain("Write the tests");
    expect(screen.getByTestId("subagents-track-row-facts-child-1").textContent).toBe("claude · 2m");
    expect(screen.getByTestId("native-controls-child-1").dataset).toMatchObject({
      server: "host",
      compact: "false",
    });
  });

  it("names a provider child by its task and shows its type underneath", () => {
    mount({ rows: [providerRow()] });

    expect(row("task-1").getAttribute("aria-label")).toBe("Map the stream package");
    expect(screen.getByTestId("subagents-track-row-facts-task-1").textContent).toBe("Explore");
    expect(screen.getByTestId("icon-provider_subagent_task-1").dataset.status).toBe("running");
  });

  it("shows a loading label for a child that has no name yet, and no empty facts line", () => {
    mount({ rows: [paseoRow({ title: null })] });

    expect(row("child-1").getAttribute("aria-label")).toBe("common.states.loading");
    expect(screen.queryByTestId("subagents-track-row-facts-child-1")).toBeNull();
  });

  it("opens a managed child on its own host and a provider child under its parent", () => {
    const { props } = mount({
      rows: [paseoRow({ id: "far", serverId: "remote" }), providerRow()],
    });

    fireEvent.click(row("far"));
    fireEvent.click(row("task-1"));

    expect(props.onOpenSubagent.mock.calls).toEqual([["far", "remote"]]);
    expect(props.onOpenProviderSubagent.mock.calls).toEqual([["parent", "task-1"]]);
  });

  it("keeps the list open only for a local child that opens in a sheet", () => {
    mount({
      rows: [
        paseoRow({ id: "sheet" }),
        paseoRow({ id: "tab" }),
        paseoRow({ id: "far", serverId: "remote" }),
      ],
      opensInSheet: vi.fn((candidate: SubagentRow) => candidate.id !== "tab"),
    });

    expect(row("sheet").dataset.closeOnSelect).toBe("false");
    expect(row("tab").dataset.closeOnSelect).toBe("true");
    // A child on another host opens on that host, away from this list.
    expect(row("far").dataset.closeOnSelect).toBe("true");
  });

  it("labels a child on another host with that host's name, or its id when unknown", () => {
    mount({
      rows: [
        paseoRow({ id: "far", serverId: "remote" }),
        paseoRow({ id: "lost", serverId: "unlisted" }),
        paseoRow({ id: "near" }),
      ],
    });

    expect(screen.getByTestId("subagents-track-row-host-far").textContent).toBe("Build box");
    expect(screen.getByTestId("subagents-track-row-host-lost").textContent).toBe("unlisted");
    expect(screen.queryByTestId("subagents-track-row-host-near")).toBeNull();
  });
});

describe("SubagentsTrack row actions", () => {
  it("archives a child on its own host and detaches a local one", () => {
    const onDetachSubagent = vi.fn();
    const { props } = mount({ onDetachSubagent });

    const archive = screen.getByTestId("subagents-track-archive-child-1");
    const detach = screen.getByTestId("subagents-track-detach-child-1");
    expect(archive.getAttribute("aria-label")).toBe(
      'subagents.archiveAction {"label":"Write the tests"}',
    );
    expect(detach.getAttribute("aria-label")).toBe(
      'subagents.detachAction {"label":"Write the tests"}',
    );

    fireEvent.click(archive);
    fireEvent.click(detach);

    expect(props.onArchiveSubagent.mock.calls).toEqual([["child-1", "host"]]);
    expect(onDetachSubagent.mock.calls).toEqual([["child-1"]]);
    // The buttons act on the row without also opening it.
    expect(props.onOpenSubagent).not.toHaveBeenCalled();
  });

  it("offers only the actions a child supports", () => {
    mount({
      rows: [
        paseoRow({ id: "no-archive", canArchive: false }),
        paseoRow({ id: "no-detach", canDetach: false }),
        paseoRow({ id: "neither", canArchive: false, canDetach: false }),
      ],
      onDetachSubagent: vi.fn(),
    });

    expect(screen.queryByTestId("subagents-track-archive-no-archive")).toBeNull();
    expect(screen.queryByTestId("subagents-track-detach-no-archive")).not.toBeNull();
    expect(screen.queryByTestId("subagents-track-archive-no-detach")).not.toBeNull();
    expect(screen.queryByTestId("subagents-track-detach-no-detach")).toBeNull();
    expect(actionCluster("neither")).toBeNull();
  });

  it("offers no detach without a handler, or for a child on another host", () => {
    mount({ rows: [paseoRow()] });
    expect(screen.queryByTestId("subagents-track-detach-child-1")).toBeNull();
    cleanup();

    const { props } = mount({
      rows: [paseoRow({ id: "far", serverId: "remote" })],
      onDetachSubagent: vi.fn(),
    });
    expect(screen.queryByTestId("subagents-track-detach-far")).toBeNull();
    fireEvent.click(screen.getByTestId("subagents-track-archive-far"));
    expect(props.onArchiveSubagent).toHaveBeenCalledWith("far", "remote");
  });

  it("gives a provider-native child no archive or detach actions", () => {
    mount({ rows: [providerRow()], onDetachSubagent: vi.fn() });

    expect(screen.queryByTestId("subagents-track-archive-task-1")).toBeNull();
    expect(screen.queryByTestId("subagents-track-detach-task-1")).toBeNull();
  });

  it("reveals the actions on hover in a wide layout and always in a compact one", () => {
    mount();
    expect(actionCluster("child-1")?.style.opacity).toBe("0");
    expect(screen.getByTestId("icon-paseo_subagent_child-1").dataset.backdrop).toBe("surface1");

    fireEvent.mouseEnter(row("child-1"));
    expect(actionCluster("child-1")?.style.opacity).toBe("1");
    expect(screen.getByTestId("icon-paseo_subagent_child-1").dataset.backdrop).toBe("surface2");
    cleanup();

    fixture.compact = true;
    mount();
    expect(actionCluster("child-1")?.style.opacity).toBe("1");
    expect(screen.getByTestId("native-controls-child-1").dataset.compact).toBe("true");
  });
});

describe("SubagentsTrack bulk archive", () => {
  const archiveRow = () => screen.queryByTestId("subagents-track-archive-finished");

  it("offers to archive finished children above the list and keeps the panel open", () => {
    const onArchiveFinished = vi.fn();
    mount({ onArchiveFinished });

    expect(archiveRow()?.getAttribute("aria-label")).toBe("subagents.archiveFinishedAction");
    expect(archiveRow()?.dataset.closeOnSelect).toBe("false");
    expect(screen.getByTestId("track-actions").dataset.divided).toBe("true");

    fireEvent.click(archiveRow()!);
    expect(onArchiveFinished).toHaveBeenCalledTimes(1);
  });

  it("is absent while nothing local is finished, or with no handler", () => {
    mount({
      rows: [
        paseoRow({ id: "busy", status: "running" }),
        // Finished, but on another host: this archives only the parent's own.
        paseoRow({ id: "far", serverId: "remote" }),
      ],
      onArchiveFinished: vi.fn(),
    });
    expect(archiveRow()).toBeNull();
    cleanup();

    mount();
    expect(archiveRow()).toBeNull();
  });

  it("shows progress and refuses presses while archiving, even after the rows are gone", () => {
    const onArchiveFinished = vi.fn();
    mount({
      rows: [],
      onArchiveFinished,
      archiveFinishedStatus: { kind: "archiving", completedCount: 1, totalCount: 3 },
    });

    expect(screen.getByTestId("subagents-track-archive-progress").textContent).toBe("1/3");
    expect(archiveRow()?.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("track-actions").dataset.divided).toBe("false");

    fireEvent.click(archiveRow()!);
    expect(onArchiveFinished).not.toHaveBeenCalled();
  });

  it("reports how many failed and lets the reader retry", () => {
    const onArchiveFinished = vi.fn();
    mount({
      rows: [paseoRow({ status: "running" })],
      onArchiveFinished,
      archiveFinishedStatus: { kind: "failed", failedCount: 2, totalCount: 5 },
    });

    expect(screen.getByTestId("subagents-track-archive-failed").textContent).toBe(
      'subagents.archiveFinishedRetry {"failed":2,"total":5}',
    );
    expect(screen.queryByTestId("subagents-track-archive-progress")).toBeNull();

    fireEvent.click(archiveRow()!);
    expect(onArchiveFinished).toHaveBeenCalledTimes(1);
  });
});
