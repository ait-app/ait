/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { AgentGoalTrack, GoalTrack, useAgentGoal } from "./goal";
import { useSessionStore } from "@/stores/session-store";
import { normalizeAgentSnapshot, projectAgentSnapshot } from "@/utils/agent-snapshots";
import { readGoal } from "./goal-model";

const runtime = vi.hoisted(() => ({
  client: null as { sendMessage: ReturnType<typeof vi.fn> } | null,
  connected: true,
}));
vi.mock("@/runtime/host-runtime", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => runtime.connected,
}));

const goal = readGoal({
  objective: "Ship the feature",
  status: "active",
  tokensUsed: 12,
  tokenBudget: 100,
  actions: { edit: true, pause: true, clear: true },
})!;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("zh-CN");
});
afterEach(cleanup);

it.each([undefined, null])(
  "hides a missing native token budget (%s) until one is supplied",
  async (tokenBudget) => {
    const snapshot = readGoal({ ...goal, tokenBudget })!;
    const onAction = vi.fn();
    const { rerender } = render(<GoalTrack goal={snapshot} onAction={onAction} />);
    fireEvent.click(screen.getByTestId("agent-goal-pill"));
    expect(await screen.findByText("Ship the feature")).toBeTruthy();
    expect(screen.queryByText(/Token 预算/u)).toBeNull();
    rerender(<GoalTrack goal={goal} onAction={onAction} />);
    expect(await screen.findByText("Token 预算：100")).toBeTruthy();
    rerender(<GoalTrack goal={snapshot} onAction={onAction} />);
    expect(screen.queryByText(/Token 预算/u)).toBeNull();
  },
);

it("opens the goal card and edits its objective without optimistic state changes", async () => {
  const onAction = vi.fn().mockResolvedValue(undefined);
  render(<GoalTrack goal={goal} onAction={onAction} />);
  fireEvent.click(screen.getByTestId("agent-goal-pill"));
  expect(await screen.findByText("Ship the feature")).toBeTruthy();
  fireEvent.click(screen.getByText("编辑目标"));
  fireEvent.change(screen.getByTestId("goal-objective-input"), { target: { value: "pause" } });
  fireEvent.click(screen.getByText("保存"));
  await waitFor(() => expect(onAction).toHaveBeenCalledWith("edit", "pause"));
  expect(goal.objective).toBe("Ship the feature");
});

it("shows only native-supported actions and retains the goal after an operation fails", async () => {
  const onAction = vi.fn().mockRejectedValue(new Error("Native refusal"));
  render(
    <GoalTrack goal={{ ...goal, actions: { ...goal.actions, edit: false } }} onAction={onAction} />,
  );
  fireEvent.click(screen.getByTestId("agent-goal-pill"));
  expect(screen.queryByText("编辑目标")).toBeNull();
  fireEvent.click(await screen.findByText("暂停目标"));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Native refusal");
  expect(screen.getByText("Ship the feature")).toBeTruthy();
});

it("omits the action footer for a read-only goal", async () => {
  render(
    <GoalTrack
      goal={{ ...goal, actions: { edit: false, pause: false, resume: false, clear: false } }}
      onAction={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByTestId("agent-goal-pill"));
  expect(await screen.findByText("Ship the feature")).toBeTruthy();
  expect(screen.queryByTestId("goal-actions")).toBeNull();
});

// A rejected action renders its alert before `busy` clears in the action's finally block, and a
// disabled button ignores clicks. Under a loaded test run the click can land in between.
async function clickWhenEnabled(text: string) {
  const button = screen.getByText(text).closest('[role="button"]');
  await waitFor(() => expect(button?.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(button ?? screen.getByText(text));
}

it("clears an earlier operation error when entering or leaving the editor", async () => {
  render(
    <GoalTrack goal={goal} onAction={vi.fn().mockRejectedValue(new Error("Native refusal"))} />,
  );
  fireEvent.click(screen.getByTestId("agent-goal-pill"));
  fireEvent.click(await screen.findByText("暂停目标"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  await clickWhenEnabled("编辑目标");
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByText("保存"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  await clickWhenEnabled("取消");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Ship the feature")).toBeTruthy();
});

it.each(["codex", "omp"])(
  "shows a restored running %s Goal before a new notification",
  async (provider) => {
    const serverId = `restored-${provider}`;
    const agent = normalizeAgentSnapshot(
      {
        id: "running-agent",
        provider,
        cwd: "/repo",
        model: null,
        status: "running",
        createdAt: "2026-11-26T00:00:00Z",
        updatedAt: "2026-11-26T00:00:00Z",
        lastUserMessageAt: null,
        currentModeId: null,
        availableModes: [],
        pendingPermissions: [],
        persistence: null,
        title: null,
        labels: {},
        capabilities: {
          supportsStreaming: true,
          supportsSessionPersistence: true,
          supportsDynamicModes: true,
          supportsMcpServers: false,
          supportsReasoningStream: true,
          supportsToolInvocations: true,
        },
        runtimeInfo: { provider, sessionId: "native-session", extra: { goal } },
      },
      serverId,
    );
    const restored = normalizeAgentSnapshot(projectAgentSnapshot(agent), serverId);
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null);
    // Both the initial agent list and an individually fetched snapshot can restore the card.
    if (provider === "codex") store.setAgents(serverId, new Map([[agent.id, restored]]));
    else store.setAgentDetails(serverId, new Map([[agent.id, restored]]));
    function RestoredGoal() {
      const snapshot = useAgentGoal(serverId, agent.id);
      return snapshot ? <GoalTrack goal={snapshot} onAction={vi.fn()} /> : null;
    }
    render(<RestoredGoal />);
    fireEvent.click(screen.getByTestId("agent-goal-pill"));
    expect(await screen.findByText("Ship the feature")).toBeTruthy();
  },
);

describe("AgentGoalTrack", () => {
  beforeEach(() => {
    runtime.client = { sendMessage: vi.fn(async () => undefined) };
    runtime.connected = true;
  });

  it("renders nothing without a goal", () => {
    const { container } = render(<AgentGoalTrack serverId="host" agentId="agent-1" goal={null} />);

    expect(container.textContent).toBe("");
  });

  it("sends goal actions to the agent as commands", async () => {
    render(<AgentGoalTrack serverId="host" agentId="agent-1" goal={goal} />);
    fireEvent.click(screen.getByTestId("agent-goal-pill"));

    fireEvent.click(await screen.findByText("清除目标"));

    await waitFor(() =>
      expect(runtime.client?.sendMessage).toHaveBeenCalledWith("agent-1", "/goal clear"),
    );
  });

  it("disables goal actions while the host is disconnected", async () => {
    runtime.connected = false;
    render(<AgentGoalTrack serverId="host" agentId="agent-1" goal={goal} />);
    fireEvent.click(screen.getByTestId("agent-goal-pill"));

    fireEvent.click(await screen.findByText("暂停目标"));

    expect(runtime.client?.sendMessage).not.toHaveBeenCalled();
  });
});
