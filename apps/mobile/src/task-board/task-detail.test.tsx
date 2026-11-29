// @vitest-environment jsdom
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, configure, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { Agent } from "@/stores/session-store";
import { buildTaskBoard, taskKey, type BoardTask, type TaskBoardHost } from "./model";
import { TaskDetail } from "./task-detail";

configure({ defaultHidden: true });

type TimelineEntry = { item: { type: string; text?: string } };

const h = vi.hoisted(() => ({
  client: {
    current: null as null | {
      cancelAgent: ReturnType<typeof vi.fn>;
      clearAgentAttention: ReturnType<typeof vi.fn>;
      fetchAgentTimeline: ReturnType<typeof vi.fn>;
    },
  },
  archiveAgent: vi.fn(),
  navigateToAgent: vi.fn(),
  subagents: vi.fn((_params: { serverId: string; parentAgentId: string }) => [] as unknown[]),
}));

vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => h.client.current }));
vi.mock("@/agent-stream/use-retained-permissions", () => ({
  useRetainedPermissions: (_client: unknown, _agentId: string, pending: unknown[]) => pending,
}));
vi.mock("@/hooks/use-archive-agent", () => ({
  useArchiveAgent: () => ({ archiveAgent: h.archiveAgent }),
}));
vi.mock("@/navigation/navigate-to-agent", () => ({ navigateToAgent: h.navigateToAgent }));
vi.mock("@/subagents", () => ({ useSubagentsForParent: h.subagents }));
vi.mock("@/components/provider-icons", () => ({ getProviderIcon: () => () => null }));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading-spinner" />,
}));
// The shared icon stub lacks the stop icon.
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  Power: () => null,
}));
vi.mock("@/components/permission-request-card", () => ({
  PermissionRequestCard: ({
    permission,
    client,
    onOpenDetails,
  }: {
    permission: { key: string; agentId: string };
    client: unknown;
    onOpenDetails: () => void;
  }) => (
    <div data-testid={`permission-${permission.key}`} data-connected={client ? "yes" : "no"}>
      <button type="button" onClick={onOpenDetails}>
        open approval
      </button>
    </div>
  ),
}));

function agent(id: string, patch: Partial<Agent> = {}): Agent {
  return {
    id,
    serverId: "local",
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastActivityAt: new Date(0),
    lastUserMessageAt: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: `Task ${id}`,
    cwd: "/code/ait",
    model: "gpt-5",
    requiresAttention: false,
    attentionReason: null,
    archivedAt: null,
    parentAgentId: null,
    labels: {},
    ...patch,
  } as Agent;
}

function board(agents: Agent[]): Map<string, BoardTask> {
  const host: TaskBoardHost = {
    serverId: "local",
    label: "Studio Mac",
    shared: false,
    agents: new Map(agents.map((item) => [item.id, item])),
    workspaces: new Map(),
  };
  return buildTaskBoard([host]).byKey;
}

function taskFor(item: Agent, others: Agent[] = []): BoardTask {
  return board([item, ...others]).get(taskKey("local", item.id))!;
}

function timeline(...entries: TimelineEntry[]) {
  h.client.current!.fetchAgentTimeline.mockResolvedValue({ entries });
}

function renderDetail(
  task: BoardTask,
  props: Partial<React.ComponentProps<typeof TaskDetail>> = {},
) {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  const queryClient = new QueryClient();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TaskDetail task={task} online onSelect={onSelect} onClose={onClose} {...props} />
    </QueryClientProvider>,
  );
  return { ...view, onSelect, onClose };
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  h.client.current = {
    cancelAgent: vi.fn(async () => {}),
    clearAgentAttention: vi.fn(async () => {}),
    fetchAgentTimeline: vi.fn(async () => ({ entries: [] })),
  };
  h.archiveAgent.mockResolvedValue(undefined);
  h.subagents.mockReturnValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("TaskDetail", () => {
  it("previews the newest assistant reply from the projected timeline tail", async () => {
    timeline(
      { item: { type: "assistant_message", text: "Older reply" } },
      { item: { type: "assistant_message", text: "Newest reply" } },
      { item: { type: "tool_call" } },
    );
    const { getByText, getByTestId, findByText } = renderDetail(taskFor(agent("a1")));

    expect(getByTestId("loading-spinner")).toBeTruthy();
    expect(await findByText("Newest reply")).toBeTruthy();
    expect(h.client.current!.fetchAgentTimeline).toHaveBeenCalledExactlyOnceWith("a1", {
      direction: "tail",
      limit: 40,
      projection: "projected",
    });
    expect(getByText("Task a1")).toBeTruthy();
    expect(getByText("ait")).toBeTruthy();
    expect(getByText("Studio Mac")).toBeTruthy();
  });

  it("says so when the recent timeline holds no assistant reply", async () => {
    timeline({ item: { type: "user_message", text: "hello" } });
    const { findByText } = renderDetail(taskFor(agent("a1")));
    expect(
      await findByText("No recent reply. Open the conversation for the full history."),
    ).toBeTruthy();
  });

  it("offers a retry when the preview fails to load", async () => {
    h.client.current!.fetchAgentTimeline.mockRejectedValueOnce(new Error("timeline down"));
    const { findByText, getByText } = renderDetail(taskFor(agent("a1")));

    expect(await findByText("Could not load the latest reply.")).toBeTruthy();
    timeline({ item: { type: "assistant_message", text: "Recovered reply" } });
    fireEvent.click(getByText("Retry"));
    expect(await findByText("Recovered reply")).toBeTruthy();
    expect(h.client.current!.fetchAgentTimeline).toHaveBeenCalledTimes(2);
  });

  it("does not load a preview while the host is offline and explains why", () => {
    const { getByText, getByTestId } = renderDetail(taskFor(agent("a1", { status: "running" })), {
      online: false,
    });

    expect(getByText("Host disconnected. Reconnect to manage this task.")).toBeTruthy();
    expect(h.client.current!.fetchAgentTimeline).not.toHaveBeenCalled();
    expect(h.subagents).not.toHaveBeenCalled();
    expect(getByTestId("task-stop").getAttribute("aria-disabled")).toBe("true");
    expect(getByTestId("task-archive").getAttribute("aria-disabled")).toBe("true");
  });

  it("closes from the header and can be shown without one", () => {
    const withHeader = renderDetail(taskFor(agent("a1")));
    expect(withHeader.getByText("Task details")).toBeTruthy();
    fireEvent.click(withHeader.getByTestId("task-detail-close"));
    expect(withHeader.onClose).toHaveBeenCalledTimes(1);
    withHeader.unmount();

    const bare = renderDetail(taskFor(agent("a1")), { showHeader: false });
    expect(bare.queryByTestId("task-detail-header")).toBeNull();
  });

  it("links back to the parent task", () => {
    const parent = agent("parent", { title: "" });
    const child = agent("child", { parentAgentId: "parent" });
    const tasks = board([parent, child]);
    const { getByText, onSelect } = renderDetail(tasks.get(taskKey("local", "child"))!, {
      parent: tasks.get(taskKey("local", "parent")),
    });

    fireEvent.click(getByText("New session"));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(taskKey("local", "parent"));
  });

  it("lists child tasks with their status and selects one", () => {
    const task = taskFor(agent("parent"), [
      agent("c1", { parentAgentId: "parent", title: "Child one", status: "running" }),
      agent("c2", { parentAgentId: "parent", title: "" }),
    ]);
    const { getByTestId, getByText, onSelect } = renderDetail(task);

    expect(getByText("Subtasks")).toBeTruthy();
    expect(getByTestId("task-child-c1").textContent).toBe("Child oneRunning");
    expect(getByTestId("task-child-c2").textContent).toBe("New sessionDone");
    fireEvent.click(getByTestId("task-child-c1"));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(taskKey("local", "c1"));
  });

  it("lists provider-native subtasks with a status derived from the row", () => {
    h.subagents.mockReturnValue([
      { id: "s1", kind: "provider", description: "Explore repo", status: "running" },
      {
        id: "s2",
        kind: "provider",
        description: "",
        title: "Write tests",
        subtitle: "3 files",
        status: "failed",
      },
      { id: "s3", kind: "provider", description: "", title: "", status: "completed" },
      { id: "s4", kind: "paseo", description: "Managed child", status: "running" },
    ]);
    const { getByText, queryByText } = renderDetail(taskFor(agent("a1")));

    expect(h.subagents).toHaveBeenCalledWith({ serverId: "local", parentAgentId: "a1" });
    const section = getByText("Subagents · codex").parentElement!;
    const rows = Array.from(section.children)
      .slice(1)
      .map((row) => row.textContent);
    expect(rows).toEqual(["Explore repoRunning", "Write tests3 filesFailed", "New sessionDone"]);
    expect(queryByText("Managed child")).toBeNull();
  });

  it("describes a read-only observation and its health", () => {
    const observation = {
      rootAgentId: "parent",
      nativeId: "native",
      status: "unknown",
      health: "stale",
      observedAt: new Date(0).toISOString(),
      description: null,
      subtitle: null,
    };
    const stale = renderDetail(
      taskFor(agent("a1", { management: "observed", observation } as Partial<Agent>)),
    );
    expect(
      stale.getByText("Read only · Awaiting status confirmation · Session unavailable"),
    ).toBeTruthy();
    expect(stale.queryByTestId("task-stop")).toBeNull();
    stale.unmount();

    const current = renderDetail(
      taskFor(
        agent("a2", {
          management: "observed",
          observation: { ...observation, status: "running", health: "current" },
        } as Partial<Agent>),
      ),
    );
    expect(current.getByText("Read only")).toBeTruthy();
  });

  it("shows the last error", () => {
    const { getByText } = renderDetail(
      taskFor(agent("a1", { status: "error", lastError: "Provider crashed" })),
    );
    expect(getByText("Provider crashed")).toBeTruthy();
    expect(within(getByText("Task a1").parentElement!).getByText("Failed")).toBeTruthy();
  });

  it("surfaces pending approvals and opens the conversation from them", () => {
    const pending = [{ id: "p1" }] as Agent["pendingPermissions"];
    const online = renderDetail(
      taskFor(agent("a1", { status: "running", pendingPermissions: pending })),
    );
    expect(online.getByText("Needs your input")).toBeTruthy();
    expect(online.getByTestId("permission-p1").dataset.connected).toBe("yes");
    fireEvent.click(online.getByText("open approval"));
    expect(h.navigateToAgent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ agentId: "a1", pin: true }),
    );
    online.unmount();

    const offline = renderDetail(
      taskFor(agent("a1", { status: "running", pendingPermissions: pending })),
      { online: false },
    );
    expect(offline.getByTestId("permission-p1").dataset.connected).toBe("no");
  });

  it("opens the conversation from the footer", () => {
    const { getByTestId } = renderDetail(taskFor(agent("a1", { workspaceId: "ws-1" })));
    fireEvent.click(getByTestId("task-open-conversation"));
    expect(h.navigateToAgent).toHaveBeenCalledExactlyOnceWith({
      serverId: "local",
      agentId: "a1",
      workspaceId: "ws-1",
      pin: true,
    });
  });

  it("stops a running task and keeps archive unavailable until it settles", async () => {
    const { getByTestId, queryByTestId } = renderDetail(
      taskFor(agent("a1", { status: "running" })),
    );

    expect(queryByTestId("task-mark-read")).toBeNull();
    expect(getByTestId("task-archive").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(getByTestId("task-stop"));
    await waitFor(() => expect(h.client.current!.cancelAgent).toHaveBeenCalledWith("a1"));
  });

  it("marks a finished task as reviewed", async () => {
    const { getByTestId } = renderDetail(
      taskFor(agent("a1", { requiresAttention: true, attentionReason: "finished" })),
    );
    fireEvent.click(getByTestId("task-mark-read"));
    await waitFor(() => expect(h.client.current!.clearAgentAttention).toHaveBeenCalledWith("a1"));
  });

  it("archives a settled task and reports a failure in the footer", async () => {
    h.archiveAgent.mockRejectedValueOnce(new Error("Archive refused"));
    const { getByTestId, findByRole } = renderDetail(taskFor(agent("a1")));

    fireEvent.click(getByTestId("task-archive"));
    expect((await findByRole("alert")).textContent).toBe("Archive refused");
    expect(h.archiveAgent).toHaveBeenCalledExactlyOnceWith({ serverId: "local", agentId: "a1" });
  });
});
