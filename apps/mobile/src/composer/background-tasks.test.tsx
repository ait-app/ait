/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import {
  AgentBackgroundTasksTrack,
  BackgroundTasksTrack,
  useAgentBackgroundTasks,
} from "./background-tasks";
import { readBackgroundTasks } from "./background-tasks-model";

vi.mock("@/components/status-ring", () => ({ StatusRing: () => null }));

const SERVER = "bg-host";

const waitingSnapshot = readBackgroundTasks({
  waiting: true,
  tasks: [
    {
      id: "task-1",
      kind: "schedule",
      summary: "Autonomous 60-min check",
      description: "Timer: 3600s",
      isDaemon: false,
    },
    {
      id: "task-2",
      kind: "shell",
      summary: "Dev server",
      description: "npm run dev",
      isDaemon: true,
    },
  ],
})!;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("zh-CN");
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER);
});

describe("BackgroundTasksTrack", () => {
  it("renders waiting tasks, daemon badges, and steer hint when steering is supported", async () => {
    render(<BackgroundTasksTrack backgroundTasks={waitingSnapshot} supportsSteer />);
    const pill = screen.getByTestId("agent-background-tasks-pill");
    expect(pill.textContent).toContain("等待 2 个后台任务");
    expect(pill.textContent).not.toMatch(/[()（）]/);

    fireEvent.click(pill);
    expect(await screen.findByText("Autonomous 60-min check")).toBeTruthy();
    expect(screen.getByText("Timer: 3600s")).toBeTruthy();
    expect(screen.getByText("定时")).toBeTruthy();
    expect(screen.getByText("常驻")).toBeTruthy();
    expect(screen.getByTestId("background-tasks-steer-hint").textContent).toContain("无需按 Esc");
  });

  it("hides the steer hint when not waiting or when steering is unavailable", async () => {
    const { rerender } = render(
      <BackgroundTasksTrack backgroundTasks={waitingSnapshot} supportsSteer={false} />,
    );
    fireEvent.click(screen.getByTestId("agent-background-tasks-pill"));
    expect(await screen.findByText("Autonomous 60-min check")).toBeTruthy();
    expect(screen.queryByTestId("background-tasks-steer-hint")).toBeNull();

    rerender(
      <BackgroundTasksTrack
        backgroundTasks={{ waiting: false, tasks: waitingSnapshot.tasks }}
        supportsSteer
      />,
    );
    expect(screen.getByTestId("agent-background-tasks-pill").textContent).toContain("2 个后台任务");
    expect(screen.queryByTestId("background-tasks-steer-hint")).toBeNull();
  });

  it("formats singular and plural pill counts naturally without parentheses", async () => {
    const singleWaiting = { waiting: true, tasks: [waitingSnapshot.tasks[0]] };
    const singleActive = { waiting: false, tasks: [waitingSnapshot.tasks[1]] };
    const { rerender } = render(<BackgroundTasksTrack backgroundTasks={singleWaiting} />);
    expect(screen.getByTestId("agent-background-tasks-pill").textContent).toContain(
      "等待 1 个后台任务",
    );

    rerender(<BackgroundTasksTrack backgroundTasks={singleActive} />);
    expect(screen.getByTestId("agent-background-tasks-pill").textContent).toContain("1 个后台任务");

    await i18n.changeLanguage("en");
    rerender(<BackgroundTasksTrack backgroundTasks={singleWaiting} />);
    expect(screen.getByTestId("agent-background-tasks-pill").textContent).toContain(
      "1 task waiting",
    );
    rerender(<BackgroundTasksTrack backgroundTasks={waitingSnapshot} />);
    expect(screen.getByTestId("agent-background-tasks-pill").textContent).toContain(
      "2 tasks waiting",
    );
    rerender(<BackgroundTasksTrack backgroundTasks={singleActive} />);
    expect(screen.getByTestId("agent-background-tasks-pill").textContent).toContain(
      "1 background task",
    );
    rerender(
      <BackgroundTasksTrack backgroundTasks={{ waiting: false, tasks: waitingSnapshot.tasks }} />,
    );
    expect(screen.getByTestId("agent-background-tasks-pill").textContent).toContain(
      "2 background tasks",
    );
  });
});

describe("AgentBackgroundTasksTrack", () => {
  it("reads runtimeInfo.extra.backgroundTasks and supportsSteer from the session store", async () => {
    const agent = normalizeAgentSnapshot(
      {
        id: "agent-1",
        provider: "antigravity",
        cwd: "/repo",
        model: null,
        status: "running",
        createdAt: "2026-12-28T10:00:00Z",
        updatedAt: "2026-12-28T10:00:00Z",
        lastUserMessageAt: null,
        currentModeId: null,
        availableModes: [],
        pendingPermissions: [],
        persistence: null,
        title: "AGY",
        labels: {},
        capabilities: {
          supportsStreaming: true,
          supportsSessionPersistence: true,
          supportsDynamicModes: false,
          supportsMcpServers: false,
          supportsReasoningStream: false,
          supportsToolInvocations: true,
          supportsSteer: true,
        },
        runtimeInfo: {
          provider: "antigravity",
          sessionId: "native-1",
          extra: {
            backgroundTasks: {
              waiting: true,
              tasks: [
                {
                  id: "task-9",
                  kind: "schedule",
                  summary: "60m check",
                  isDaemon: false,
                },
              ],
            },
          },
        },
      },
      SERVER,
    );
    const store = useSessionStore.getState();
    store.initializeSession(SERVER, null);
    store.setAgents(SERVER, new Map([[agent.id, agent]]));

    function Harness() {
      const bg = useAgentBackgroundTasks(SERVER, agent.id);
      return (
        <AgentBackgroundTasksTrack serverId={SERVER} agentId={agent.id} backgroundTasks={bg} />
      );
    }

    render(<Harness />);
    fireEvent.click(screen.getByTestId("agent-background-tasks-pill"));
    expect(await screen.findByText("60m check")).toBeTruthy();
    expect(screen.getByTestId("background-tasks-steer-hint")).toBeTruthy();
  });
});
