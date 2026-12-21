// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { SchedulesTable, type ScheduleRowView } from "./schedules-table";

const mutations = vi.hoisted(() => ({
  pauseSchedule: vi.fn(),
  resumeSchedule: vi.fn(),
  runScheduleNow: vi.fn(),
  deleteSchedule: vi.fn(),
}));
const confirm = vi.hoisted(() => vi.fn<(options: { destructive?: boolean }) => Promise<boolean>>());

vi.mock("@/hooks/use-schedule-mutations", () => ({ useScheduleMutations: () => mutations }));
vi.mock("@/components/provider-icons", () => ({ getProviderIcon: () => () => null }));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ show: vi.fn(), copied: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: confirm }));
const navigation = vi.hoisted(() => ({ workspace: vi.fn(), agent: vi.fn() }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: navigation.workspace,
}));
vi.mock("@/navigation/navigate-to-agent", () => ({ navigateToAgent: navigation.agent }));
vi.mock("@/workspace/open-in-new-window/menu-item", () => ({
  OpenWorkspaceInNewWindowMenuItem: () => null,
}));
// The real switch animates through reanimated, which jsdom cannot run.
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
    testID,
  }: {
    value: boolean;
    onValueChange: (value: boolean) => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    testID?: string;
  }) => (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      aria-label={accessibilityLabel}
      disabled={disabled}
      data-testid={testID}
      onClick={() => onValueChange(!value)}
    />
  ),
}));

function row(): ScheduleRowView {
  return {
    schedule: {
      id: "nightly",
      serverId: "host-a",
      serverName: "My host",
      workspaceId: "workspace-a",
      name: "Nightly",
      prompt: "Run the nightly checks",
      target: { type: "new-agent", config: { provider: "codex" } },
      cadence: { type: "every", everyMs: 86_400_000 },
      status: "active",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      nextRunAt: null,
      lastRunAt: null,
      pausedAt: null,
      maxRuns: null,
      expiresAt: null,
    },
    targetLabel: "New agent",
    provider: null,
    state: "active",
    serverName: "My host",
    singleHost: true,
  } as ScheduleRowView;
}

async function chooseDelete() {
  fireEvent.click(screen.getByTestId("schedule-kebab-nightly"));
  const action = await screen.findByTestId("schedule-menu-delete-nightly");
  await act(async () => fireEvent.click(action));
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  vi.clearAllMocks();
  mutations.deleteSchedule.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SchedulesTable delete", () => {
  it("deletes a task only after the user confirms", async () => {
    confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<SchedulesTable rows={[row()]} onEditSchedule={vi.fn()} />);

    await chooseDelete();
    expect(confirm).toHaveBeenCalledOnce();
    expect(mutations.deleteSchedule).not.toHaveBeenCalled();

    await chooseDelete();
    await waitFor(() => expect(mutations.deleteSchedule).toHaveBeenCalledWith("nightly"));
    expect(confirm.mock.calls[1]?.[0]).toMatchObject({ destructive: true });
  });
});

describe("ScheduleRow status switch", () => {
  it("pauses an active schedule from its switch and names it for assistive tech", () => {
    mutations.pauseSchedule.mockResolvedValue(undefined);
    render(<SchedulesTable rows={[row()]} onEditSchedule={vi.fn()} />);
    const toggle = screen.getByTestId("schedule-toggle-status-nightly");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("Active: Nightly");
    fireEvent.click(toggle);
    expect(mutations.pauseSchedule).toHaveBeenCalledWith("nightly");
  });

  it("resumes a paused schedule from its switch", () => {
    mutations.resumeSchedule.mockResolvedValue(undefined);
    const paused = row();
    paused.schedule.status = "paused";
    paused.state = "paused";
    render(<SchedulesTable rows={[paused]} onEditSchedule={vi.fn()} />);
    const toggle = screen.getByTestId("schedule-toggle-status-nightly");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(mutations.resumeSchedule).toHaveBeenCalledWith("nightly");
  });

  it("keeps the badge for a state the switch cannot show", () => {
    const gone = row();
    gone.state = "targetGone";
    render(<SchedulesTable rows={[gone]} onEditSchedule={vi.fn()} />);
    expect(screen.queryByTestId("schedule-toggle-status-nightly")).toBeNull();
    expect(screen.getByText("Target gone")).toBeTruthy();
  });
});

describe("ScheduleRow hover", () => {
  it("highlights the row under the pointer and clears it when the pointer leaves", () => {
    render(<SchedulesTable rows={[row()]} onEditSchedule={vi.fn()} />);
    const target = screen.getByTestId("schedule-row-nightly");
    const container = target.parentElement as HTMLElement;
    const resting = container.style.backgroundColor;

    act(() => {
      fireEvent(target, new MouseEvent("pointerover", { bubbles: true, relatedTarget: null }));
    });
    const hovered = container.style.backgroundColor;
    act(() => {
      fireEvent(
        target,
        new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body }),
      );
    });

    expect(hovered).not.toBe(resting);
    expect(container.style.backgroundColor).toBe(resting);
  });
});

describe("SchedulesTable workspace menu", () => {
  it("opens the schedule's workspace from a right click, beside the schedule's own actions", async () => {
    const linked = { ...row(), workspaceLink: { workspaceId: "workspace-a", targetAgentId: null } };
    render(<SchedulesTable rows={[linked]} onEditSchedule={vi.fn()} />);

    fireEvent.contextMenu(screen.getByTestId("schedule-row-nightly"));
    await screen.findByTestId("schedule-context-menu-nightly");
    expect(screen.getByTestId("schedule-menu-delete-nightly")).toBeTruthy();
    expect(screen.queryByTestId("schedule-menu-open-target-nightly")).toBeNull();

    fireEvent.click(screen.getByTestId("schedule-menu-nightly-open-workspace"));
    expect(navigation.workspace).toHaveBeenCalledWith({
      serverId: "host-a",
      workspaceId: "workspace-a",
    });
  });

  it("shows the schedule in its workspace's schedule tab", async () => {
    const linked = { ...row(), workspaceLink: { workspaceId: "workspace-a", targetAgentId: null } };
    render(<SchedulesTable rows={[linked]} onEditSchedule={vi.fn()} />);

    fireEvent.click(screen.getByTestId("schedule-kebab-nightly"));
    fireEvent.click(await screen.findByTestId("schedule-menu-show-in-workspace-nightly"));
    expect(navigation.workspace).toHaveBeenCalledWith({
      serverId: "host-a",
      workspaceId: "workspace-a",
      target: { kind: "schedule", scheduleId: "nightly" },
    });
  });

  it("offers the target session and disables the workspace when it is gone", async () => {
    const linked = { ...row(), workspaceLink: { workspaceId: null, targetAgentId: "agent-1" } };
    render(<SchedulesTable rows={[linked]} onEditSchedule={vi.fn()} />);

    fireEvent.contextMenu(screen.getByTestId("schedule-row-nightly"));
    await screen.findByTestId("schedule-context-menu-nightly");
    expect(screen.getByTestId("schedule-menu-nightly-open-workspace").textContent).toContain(
      "Workspace not available",
    );
    fireEvent.click(screen.getByTestId("schedule-menu-nightly-open-workspace"));
    expect(navigation.workspace).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("schedule-menu-open-target-nightly"));
    expect(navigation.agent).toHaveBeenCalledWith({
      serverId: "host-a",
      agentId: "agent-1",
      workspaceId: undefined,
    });
  });
});
