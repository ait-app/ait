/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { seedSessionWorkspaces } from "@/test/seed-session";
import { CommandArgumentHint } from "./command-argument-hint-view";
import { WorkspaceDiffStatPill } from "./diff-stat-pill";
import { ComposerImportPill } from "./draft/import-pill";
import {
  resolveComposerTrackControlOffset,
  resolveComposerTrackTailClearance,
} from "./pill-styles";
import { AgentTaskList } from "./task-list";

const SERVER_ID = "diff-stat-pill-view";
const WORKSPACE_ID = "workspace";

const h = vi.hoisted(() => ({
  commandsQuery: null as unknown,
  commands: [] as { name: string; description: string; argumentHint: string }[],
}));

vi.mock("@/hooks/use-agent-commands-query", () => ({
  useAgentCommandsQuery: (input: unknown) => {
    h.commandsQuery = input;
    return { commands: h.commands };
  },
}));
vi.mock("@/composer/tracks", () => ({
  ComposerTrackPill: (props: {
    testID: string;
    accessibilityLabel: string;
    panelTitle: string;
    segments: { text: string }[];
    children: React.ReactNode;
  }) => (
    <section
      data-testid={props.testID}
      aria-label={props.accessibilityLabel}
      data-title={props.panelTitle}
      data-label={props.segments.map((segment) => segment.text).join(" ")}
    >
      {props.children}
    </section>
  ),
  ComposerTrackRow: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="task-row">{children}</div>
  ),
}));

const workspace: WorkspaceDescriptor = {
  id: WORKSPACE_ID,
  projectId: "project",
  projectDisplayName: "Project",
  projectRootPath: "/repo",
  workspaceDirectory: "/repo",
  projectKind: "git",
  workspaceKind: "local_checkout",
  name: "main",
  status: "done",
  statusEnteredAt: null,
  archivingAt: null,
  diffStat: null,
  scripts: [],
};

function setDiffStat(diffStat: WorkspaceDescriptor["diffStat"]): void {
  useSessionStore.getState().setWorkspaces(SERVER_ID, (workspaces) => {
    const next = new Map(workspaces);
    next.set(WORKSPACE_ID, { ...workspace, diffStat });
    return next;
  });
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.commands = [];
  useSessionStore.getState().initializeSession(SERVER_ID, null as unknown as DaemonClient);
  seedSessionWorkspaces(SERVER_ID, new Map([[WORKSPACE_ID, workspace]]));
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER_ID);
  vi.unstubAllGlobals();
});

describe("WorkspaceDiffStatPill", () => {
  it("appears only while the workspace has changes and opens the changes view", () => {
    const onPress = vi.fn();
    render(
      <WorkspaceDiffStatPill serverId={SERVER_ID} workspaceId={WORKSPACE_ID} onPress={onPress} />,
    );
    expect(screen.queryByTestId("composer-diff-stat-pill")).toBeNull();

    act(() => setDiffStat({ additions: 12, deletions: 3 }));
    const pill = screen.getByTestId("composer-diff-stat-pill");
    expect(pill.getAttribute("aria-label")).toBe("Open Changes tab");
    expect(pill.textContent).toBe("+12-3");
    fireEvent.click(pill);
    expect(onPress).toHaveBeenCalledTimes(1);

    act(() => setDiffStat({ additions: 0, deletions: 0 }));
    expect(screen.queryByTestId("composer-diff-stat-pill")).toBeNull();
  });
});

describe("ComposerImportPill", () => {
  it("opens the import flow unless it is disabled", () => {
    const onPress = vi.fn();
    const view = render(<ComposerImportPill onPress={onPress} />);
    const pill = screen.getByTestId("composer-import-agent-pill");
    expect(pill.getAttribute("aria-label")).toBe(pill.textContent);

    fireEvent.click(pill);
    expect(onPress).toHaveBeenCalledTimes(1);

    view.rerender(<ComposerImportPill onPress={onPress} disabled />);
    fireEvent.click(screen.getByTestId("composer-import-agent-pill"));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe("composer pill clearances", () => {
  it("reserves room for a pill above the composer, tighter on compact screens", () => {
    expect(resolveComposerTrackTailClearance(false)).toBe(62);
    expect(resolveComposerTrackTailClearance(true)).toBe(64);
  });

  it("centres a floating control on the pill row", () => {
    // A 48px control on the 32px pill row sits 8px lower than the pill's own clearance.
    expect(resolveComposerTrackControlOffset(false, 48)).toBe(2);
    expect(resolveComposerTrackControlOffset(true, 48)).toBe(0);
    expect(resolveComposerTrackControlOffset(false, 32)).toBe(10);
  });
});

describe("AgentTaskList", () => {
  it("renders nothing without tasks", () => {
    const view = render(<AgentTaskList tasks={[]} />);
    expect(view.container.childElementCount).toBe(0);

    view.rerender(<AgentTaskList tasks={undefined} />);
    expect(view.container.childElementCount).toBe(0);
  });

  it("summarises progress and lists each task under its phase", () => {
    render(
      <AgentTaskList
        tasks={[
          {
            id: "a",
            text: "Read the code",
            completed: true,
            group: { id: "g1", title: "Explore" },
          },
          {
            id: "b",
            text: "Write the fix",
            activeForm: "Writing the fix",
            completed: false,
            status: "in_progress",
            group: { id: "g2", title: "Build" },
          },
          {
            id: "c",
            text: "Run the tests",
            completed: false,
            status: "completed",
            group: { id: "g2", title: "Build" },
          },
        ]}
      />,
    );

    const card = screen.getByTestId("agent-task-list-header");
    expect(card.getAttribute("aria-label")).toBe("TODO, 2/3 tasks");
    expect(card.getAttribute("data-label")).toBe("TODO 2/3");
    expect(card.getAttribute("data-title")).toBe("Tasks");
    expect(screen.getAllByTestId("task-row")).toHaveLength(3);
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
      "Explore",
      "Build",
    ]);
    expect(card.textContent).toContain("Writing the fix");
    expect(card.textContent).toContain("Read the code");
  });
});

function textSource(value: string) {
  return { getSnapshot: () => value, subscribe: () => () => undefined };
}

describe("CommandArgumentHint", () => {
  it("shows a command's argument hint once the command name is followed by a space", () => {
    h.commands = [{ name: "goal", description: "", argumentHint: "[objective]" }];
    const view = render(
      <CommandArgumentHint text={textSource("/goal ")} serverId="s" agentId="a" />,
    );

    expect(screen.getByTestId("composer-command-argument-hint").textContent).toBe("[objective]");
    expect(h.commandsQuery).toMatchObject({ serverId: "s", agentId: "a", enabled: true });

    view.rerender(
      <CommandArgumentHint text={textSource("/goal ship it")} serverId="s" agentId="a" />,
    );
    expect(screen.queryByTestId("composer-command-argument-hint")).toBeNull();
    expect(h.commandsQuery).toMatchObject({ enabled: false });
  });

  it("shows nothing for a command without a hint or text that is not a command", () => {
    h.commands = [{ name: "clear", description: "", argumentHint: "" }];
    const view = render(
      <CommandArgumentHint text={textSource("/clear ")} serverId="s" agentId="a" />,
    );
    expect(screen.queryByTestId("composer-command-argument-hint")).toBeNull();

    view.rerender(<CommandArgumentHint text={textSource("hello ")} serverId="s" agentId="a" />);
    expect(screen.queryByTestId("composer-command-argument-hint")).toBeNull();
    expect(h.commandsQuery).toMatchObject({ enabled: false });
  });
});
