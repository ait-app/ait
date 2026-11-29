/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PanelDescriptor } from "@/panels/panel-registry";

interface ScheduleTabProps {
  serverId: string;
  workspace: { id: string; name: string; cwd: string };
  scheduleId?: string;
  view?: string;
  filter?: string;
  interactive: boolean;
  onBrowse: (filter?: string) => void;
  onOpen: (scheduleId: string) => void;
  onCreate: () => void;
  onEditTask: (scheduleId: string) => void;
  onOpenAgent: (agentId: string) => void;
}

const h = vi.hoisted(() => ({
  pane: null as unknown,
  interactive: true,
  workspace: null as unknown,
  scheduleTab: null as unknown,
  detail: undefined as unknown,
  detailArgs: null as unknown,
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/schedules/workspace-schedule-tab", () => ({
  WorkspaceScheduleTab: (props: unknown) => {
    h.scheduleTab = props;
    return <div data-testid="schedule-tab" />;
  },
}));
vi.mock("@/panels/pane-context", () => ({
  usePaneContext: () => h.pane,
  usePaneFocus: () => ({ isInteractive: h.interactive }),
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspaceFields: (
    _serverId: string,
    _workspaceId: string,
    select: (descriptor: unknown) => unknown,
  ) => (h.workspace ? select(h.workspace) : null),
}));
vi.mock("@/schedules/use-workspace-schedules", () => ({
  useScheduleDetail: (...args: unknown[]) => {
    h.detailArgs = args;
    return { data: h.detail };
  },
}));
vi.mock("@/utils/schedule-format", () => ({
  resolveScheduleTitle: (schedule: { name: string }) => `Schedule: ${schedule.name}`,
}));

const { schedulePanelRegistration } = await import("./schedule-panel");
const SchedulePanel = schedulePanelRegistration.component;

function paneContext(target: Record<string, unknown>) {
  return {
    serverId: "host-a",
    workspaceId: "workspace-a",
    target: { kind: "schedule", ...target },
    retargetCurrentTab: vi.fn(),
    openTab: vi.fn(),
  };
}

function scheduleTab(): ScheduleTabProps {
  return h.scheduleTab as ScheduleTabProps;
}

function retarget(): ReturnType<typeof vi.fn> {
  return (h.pane as ReturnType<typeof paneContext>).retargetCurrentTab;
}

function describeTab(target: Record<string, unknown>): PanelDescriptor {
  let descriptor: PanelDescriptor | null = null;
  function Probe() {
    descriptor = schedulePanelRegistration.useDescriptor({ kind: "schedule", ...target } as never, {
      serverId: "host-a",
      workspaceId: "workspace-a",
      tabId: "tab-1",
    });
    return null;
  }
  render(<Probe />);
  return descriptor!;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.pane = paneContext({});
  h.interactive = true;
  h.workspace = {
    id: "workspace-a",
    name: "ait",
    title: "  Ait main  ",
    workspaceDirectory: "/repo",
  };
  h.scheduleTab = null;
  h.detail = undefined;
  h.detailArgs = null;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("schedule tab descriptor", () => {
  it.each([
    ["the schedule list", {}, "schedules.browse"],
    ["a new schedule", { view: "create" }, "schedules.new"],
    [
      "a schedule that is still loading",
      { scheduleId: "schedule-1" },
      "schedules.product.schedule",
    ],
  ])("names %s", (_name, target, label) => {
    expect(describeTab(target)).toMatchObject({
      label,
      subtitle: label,
      tooltip: label,
      titleState: "ready",
      statusBucket: null,
    });
  });

  it("titles the tab after the loaded schedule without polling for it", () => {
    h.detail = { name: "Nightly build" };

    expect(describeTab({ scheduleId: "schedule-1" }).label).toBe("Schedule: Nightly build");
    expect(h.detailArgs).toEqual(["host-a", "schedule-1", false]);
  });
});

describe("SchedulePanel", () => {
  it("says the workspace directory is missing instead of showing schedules", () => {
    h.workspace = { id: "workspace-a", name: "ait", workspaceDirectory: null };
    const view = render(<SchedulePanel />);

    expect(view.container.textContent).toBe("panels.file.directoryMissing");
    expect(screen.queryByTestId("schedule-tab")).toBeNull();
  });

  it("says the same while the workspace itself is unknown", () => {
    h.workspace = null;
    const view = render(<SchedulePanel />);

    expect(view.container.textContent).toBe("panels.file.directoryMissing");
  });

  it("rejects a tab that is not a schedule tab", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.pane = { ...paneContext({}), target: { kind: "files" } };

    expect(() => render(<SchedulePanel />)).toThrow(/requires schedule target/);
  });

  it("shows the workspace's schedules under its title, or its name when untitled", () => {
    h.pane = paneContext({ scheduleId: "schedule-1", view: "edit", filter: "past" });
    const view = render(<SchedulePanel />);

    expect(scheduleTab()).toMatchObject({
      serverId: "host-a",
      workspace: { id: "workspace-a", name: "Ait main", cwd: "/repo" },
      scheduleId: "schedule-1",
      view: "edit",
      filter: "past",
      interactive: true,
    });

    h.workspace = { id: "workspace-a", name: "ait", title: "   ", workspaceDirectory: "/repo" };
    view.rerender(<SchedulePanel key="untitled" />);

    expect(scheduleTab().workspace.name).toBe("ait");
  });

  it("navigates within the tab and keeps the active filter", () => {
    h.pane = paneContext({ filter: "past" });
    render(<SchedulePanel />);

    scheduleTab().onOpen("schedule-2");
    expect(retarget()).toHaveBeenLastCalledWith({
      kind: "schedule",
      scheduleId: "schedule-2",
      filter: "past",
    });

    scheduleTab().onCreate();
    expect(retarget()).toHaveBeenLastCalledWith({
      kind: "schedule",
      view: "create",
      filter: "past",
    });

    scheduleTab().onEditTask("schedule-2");
    expect(retarget()).toHaveBeenLastCalledWith({
      kind: "schedule",
      scheduleId: "schedule-2",
      view: "edit",
      filter: "past",
    });

    scheduleTab().onBrowse();
    expect(retarget()).toHaveBeenLastCalledWith({ kind: "schedule", view: "list", filter: "past" });

    scheduleTab().onBrowse("upcoming");
    expect(retarget()).toHaveBeenLastCalledWith({ kind: "schedule", view: "list" });
  });

  it("leaves the filter out of the tab while the default one is showing", () => {
    render(<SchedulePanel />);

    scheduleTab().onBrowse();
    expect(retarget()).toHaveBeenLastCalledWith({ kind: "schedule", view: "list" });

    scheduleTab().onOpen("schedule-2");
    expect(retarget()).toHaveBeenLastCalledWith({ kind: "schedule", scheduleId: "schedule-2" });

    scheduleTab().onCreate();
    expect(retarget()).toHaveBeenLastCalledWith({ kind: "schedule", view: "create" });

    scheduleTab().onEditTask("schedule-2");
    expect(retarget()).toHaveBeenLastCalledWith({
      kind: "schedule",
      scheduleId: "schedule-2",
      view: "edit",
    });
  });

  it("opens a schedule's agent in its own tab", () => {
    render(<SchedulePanel />);

    scheduleTab().onOpenAgent("agent-1");

    expect((h.pane as ReturnType<typeof paneContext>).openTab).toHaveBeenCalledWith({
      kind: "agent",
      agentId: "agent-1",
    });
    expect(retarget()).not.toHaveBeenCalled();
  });
});
