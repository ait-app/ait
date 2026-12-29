/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { useSessionStore, type Agent } from "@/stores/session-store";
import type { ArchiveFinishedStatus, SubagentRow } from "@/subagents";

const SERVER = "host-a";
const WORKSPACE = "workspace-a";

interface TrackProps {
  serverId: string;
  rows: unknown[];
  opensInSheet: unknown;
  onOpenSubagent: (subagentId: string, serverId: string) => void;
  onOpenProviderSubagent: (parentAgentId: string, subagentId: string) => void;
  onArchiveSubagent: unknown;
  onArchiveFinished: unknown;
  archiveFinishedStatus: unknown;
  onDetachSubagent?: unknown;
}

const h = vi.hoisted(() => ({
  compact: false,
  hasDiffStat: false,
  goal: null as unknown,
  track: null as unknown,
  vibeTrack: null as unknown,
  archiveSubagent: () => {},
  detachSubagent: () => {},
  opensInSheet: () => false,
  navigateToAgent: null as unknown as (input: unknown) => void,
  openPreferredWorkspaceTarget: null as unknown as (input: unknown) => void,
  openComposerChanges: null as unknown as (input: unknown) => void,
}));

vi.mock("@/composer/diff-stat-pill", () => ({
  WorkspaceDiffStatPill: (props: { onPress: () => void }) => (
    <button type="button" data-testid="diff-stat-pill" onClick={props.onPress} />
  ),
}));
vi.mock("@/composer/task-list", () => ({
  AgentTaskList: (props: { tasks?: unknown[] }) => (
    <div data-testid="task-list">{props.tasks?.length ?? 0}</div>
  ),
}));
vi.mock("@/composer/tracks", () => ({
  ComposerTrackBar: (props: { children: ReactNode }) => (
    <div data-testid="track-bar">{props.children}</div>
  ),
}));
vi.mock("@/composer/vibe", () => ({
  AgentVibeTrack: (props: unknown) => {
    h.vibeTrack = props;
    return null;
  },
  useAgentVibe: () => null,
}));
vi.mock("@/composer/goal", () => ({ AgentGoalTrack: () => null, useAgentGoal: () => h.goal }));
vi.mock("@/composer/workspace-diff-stat", () => ({
  useWorkspaceHasDiffStat: () => h.hasDiffStat,
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => h.compact,
}));
vi.mock("@/hooks/use-settings", () => ({
  useSettings: (selector: (settings: { openInSidePane: string }) => unknown) =>
    selector({ openInSidePane: "side-pane-preferences" }),
}));
vi.mock("@/panels/pane-context", () => ({ usePaneContext: () => ({ tabId: "tab-parent" }) }));
vi.mock("@/subagents", () => ({
  useArchiveSubagent: () => h.archiveSubagent,
  useDetachSubagent: () => h.detachSubagent,
  useSubagentOpensInSheet: () => h.opensInSheet,
}));
vi.mock("@/subagents/track", () => ({
  SubagentsTrack: (props: unknown) => {
    h.track = props;
    return <div data-testid="subagents-track" />;
  },
}));
vi.mock("@/navigation/navigate-to-agent", () => ({
  navigateToAgent: (input: unknown) => h.navigateToAgent(input),
}));
vi.mock("@/workspace-tabs/open-beside", () => ({
  openPreferredWorkspaceTarget: (input: unknown) => h.openPreferredWorkspaceTarget(input),
}));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({
  openComposerChanges: (input: unknown) => h.openComposerChanges(input),
}));

const { AgentTracks, hasAgentTracks } = await import("./agent-tracks");

const idle = { kind: "idle" } as ArchiveFinishedStatus;
const rows = [{ id: "child-1" }] as unknown as SubagentRow[];

function tracks(overrides: Partial<React.ComponentProps<typeof AgentTracks>> = {}) {
  return (
    <AgentTracks
      serverId={SERVER}
      workspaceId={WORKSPACE}
      agentId="agent-parent"
      cwd="/repo"
      subagentRows={rows}
      tasks={undefined}
      archiveFinishedStatus={idle}
      onArchiveFinished={() => {}}
      {...overrides}
    />
  );
}

function track(): TrackProps {
  return h.track as TrackProps;
}

function setSession(patch: Record<string, unknown>): void {
  useSessionStore.setState((previous) => ({
    sessions: {
      ...previous.sessions,
      [SERVER]: { ...previous.sessions[SERVER]!, ...patch },
    },
  }));
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.compact = false;
  h.hasDiffStat = false;
  h.goal = null;
  h.track = null;
  h.vibeTrack = null;
  h.navigateToAgent = vi.fn();
  h.openPreferredWorkspaceTarget = vi.fn();
  h.openComposerChanges = vi.fn();
  useSessionStore.getState().initializeSession(SERVER, {} as DaemonClient);
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("hasAgentTracks", () => {
  const nothing = { subagentRows: [], tasks: undefined, archiveFinishedStatus: idle };

  it("is false when the agent has nothing to show above the composer", () => {
    expect(hasAgentTracks(nothing)).toBe(false);
    expect(hasAgentTracks({ ...nothing, tasks: [] })).toBe(false);
  });

  it.each([
    ["background tasks", { hasBackgroundTasks: true }],
    ["a goal", { hasGoal: true }],
    ["a vibe", { hasVibe: true }],
    ["subagents", { subagentRows: rows }],
    ["tasks", { tasks: [{ text: "write tests", completed: false }] as never }],
    ["an archive in progress", { archiveFinishedStatus: { kind: "running" } as never }],
  ])("is true for %s", (_name, input) => {
    expect(hasAgentTracks({ ...nothing, ...input })).toBe(true);
  });
});

describe("AgentTracks", () => {
  it("renders nothing when there is neither a track nor workspace changes", () => {
    const { container } = render(tracks({ subagentRows: [] }));

    expect(container.childElementCount).toBe(0);
  });

  it("shows the row for workspace changes alone and opens them from the pill", () => {
    h.hasDiffStat = true;
    h.compact = true;
    render(tracks({ subagentRows: [] }));

    fireEvent.click(screen.getByTestId("diff-stat-pill"));

    expect(h.openComposerChanges).toHaveBeenCalledWith({
      isCompact: true,
      workspaceKey: `${SERVER}:${WORKSPACE}`,
      checkout: { serverId: SERVER, cwd: "/repo", isGit: true },
      preferences: "side-pane-preferences",
    });
  });

  it("does not open changes for a tab that names no workspace", () => {
    h.hasDiffStat = true;
    render(tracks({ workspaceId: " " }));

    fireEvent.click(screen.getByTestId("diff-stat-pill"));

    expect(h.openComposerChanges).not.toHaveBeenCalled();
  });

  it("hands the subagent track its rows, tasks and archive controls", () => {
    const onArchiveFinished = vi.fn();
    const tasks = [{ text: "write tests", completed: false }] as never;
    render(tracks({ tasks, onArchiveFinished }));

    expect(screen.getByTestId("task-list").textContent).toBe("1");
    expect(track()).toMatchObject({
      serverId: SERVER,
      rows,
      opensInSheet: h.opensInSheet,
      onArchiveSubagent: h.archiveSubagent,
      onArchiveFinished,
      archiveFinishedStatus: idle,
    });
    expect(track().onDetachSubagent).toBeUndefined();
    expect(h.vibeTrack).toMatchObject({ rows, onOpenSubagent: track().onOpenSubagent });
  });

  it("offers detaching only on a host that supports it", () => {
    setSession({ serverInfo: { features: { agentDetach: true } } });
    render(tracks());

    expect(track().onDetachSubagent).toBe(h.detachSubagent);
  });

  it("opens a subagent of this workspace beside its parent tab", () => {
    setSession({
      agents: new Map([["child-1", { id: "child-1", workspaceId: WORKSPACE } as unknown as Agent]]),
    });
    render(tracks());

    track().onOpenSubagent("child-1", SERVER);

    expect(h.openPreferredWorkspaceTarget).toHaveBeenCalledWith({
      workspaceKey: `${SERVER}:${WORKSPACE}`,
      target: { kind: "agent", agentId: "child-1" },
      source: "subagents",
      preferences: "side-pane-preferences",
      parentTabId: "tab-parent",
    });
    expect(h.navigateToAgent).not.toHaveBeenCalled();
  });

  it("opens a subagent it has no record of in this workspace", () => {
    render(tracks());

    track().onOpenSubagent("child-unknown", SERVER);

    expect(h.openPreferredWorkspaceTarget).toHaveBeenCalledWith(
      expect.objectContaining({ target: { kind: "agent", agentId: "child-unknown" } }),
    );
  });

  it("navigates to a subagent that lives in another workspace", () => {
    setSession({
      agentDetails: new Map([
        ["child-1", { id: "child-1", workspaceId: "workspace-b" } as unknown as Agent],
      ]),
    });
    render(tracks());

    track().onOpenSubagent("child-1", SERVER);

    expect(h.navigateToAgent).toHaveBeenCalledWith({ serverId: SERVER, agentId: "child-1" });
    expect(h.openPreferredWorkspaceTarget).not.toHaveBeenCalled();
  });

  it("navigates to a subagent that runs on another host", () => {
    render(tracks());

    track().onOpenSubagent("child-remote", "host-b");

    expect(h.navigateToAgent).toHaveBeenCalledWith({ serverId: "host-b", agentId: "child-remote" });
    expect(h.openPreferredWorkspaceTarget).not.toHaveBeenCalled();
  });

  it("opens a provider subagent beside its parent tab", () => {
    render(tracks());

    track().onOpenProviderSubagent("agent-parent", "task-1");

    expect(h.openPreferredWorkspaceTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { kind: "provider_subagent", parentAgentId: "agent-parent", subagentId: "task-1" },
        parentTabId: "tab-parent",
      }),
    );
  });
});
