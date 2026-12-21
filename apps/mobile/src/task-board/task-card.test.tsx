// @vitest-environment jsdom
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, configure, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { Agent } from "@/stores/session-store";
import { buildTaskBoard, taskKey, type BoardTask, type TaskBoardHost } from "./model";
import { TaskCard } from "./task-card";

configure({ defaultHidden: true });

const h = vi.hoisted(() => ({
  client: {
    current: null as null | {
      cancelAgent: ReturnType<typeof vi.fn>;
      clearAgentAttention: ReturnType<typeof vi.fn>;
    },
  },
  archiveAgent: vi.fn(),
  navigateToAgent: vi.fn(),
  navigateToWorkspace: vi.fn(),
  providerIcon: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => h.client.current }));
vi.mock("@/agent-stream/use-retained-permissions", () => ({
  useRetainedPermissions: (_client: unknown, _agentId: string, pending: unknown[]) => pending,
}));
vi.mock("@/hooks/use-archive-agent", () => ({
  useArchiveAgent: () => ({ archiveAgent: h.archiveAgent }),
}));
vi.mock("@/navigation/navigate-to-agent", () => ({ navigateToAgent: h.navigateToAgent }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: h.navigateToWorkspace,
}));
vi.mock("@/workspace/open-in-new-window/menu-item", () => ({
  OpenWorkspaceInNewWindowMenuItem: () => null,
}));
vi.mock("@/components/provider-icons", () => ({
  getProviderIcon: (provider: string, serverId: string) => {
    h.providerIcon(provider, serverId);
    return () => null;
  },
}));
vi.mock("@/components/project-icon-view", () => ({
  ProjectIconView: ({ initial, iconDataUri }: { initial: string; iconDataUri: string | null }) => (
    <span data-testid="project-icon" data-icon={iconDataUri ?? ""}>
      {initial}
    </span>
  ),
}));
// The shared icon stub lacks the elapsed-time and stop icons.
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  Hourglass: () => null,
  Power: () => null,
}));
vi.mock("@/components/permission-request-card", () => ({
  PermissionRequestCard: ({
    permission,
    client,
    onOpenDetails,
    onOpenSession,
  }: {
    permission: { key: string; agentId: string };
    client: unknown;
    onOpenDetails: () => void;
    onOpenSession: () => void;
  }) => (
    <div
      data-testid={`permission-${permission.key}`}
      data-agent={permission.agentId}
      data-connected={client ? "yes" : "no"}
    >
      <button type="button" onClick={onOpenDetails}>
        details
      </button>
      <button type="button" onClick={onOpenSession}>
        session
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

const permission = (id: string) => ({ id }) as Agent["pendingPermissions"][number];

function renderCard(
  task: BoardTask,
  props: Partial<React.ComponentProps<typeof TaskCard>> = {},
  onSelect = vi.fn(),
) {
  const queryClient = new QueryClient();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TaskCard task={task} selected={false} online onSelect={onSelect} {...props} />
    </QueryClientProvider>,
  );
  return { ...view, onSelect };
}

/** react-native-web listens for the native, non-bubbling hover events on the element itself. */
function hover(element: HTMLElement, phase: "enter" | "leave") {
  const family = typeof window.PointerEvent === "function" ? "pointer" : "mouse";
  act(() => {
    element.dispatchEvent(new Event(`${family}${phase}`));
  });
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  h.client.current = {
    cancelAgent: vi.fn(async () => {}),
    clearAgentAttention: vi.fn(async () => {}),
  };
  h.archiveAgent.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("TaskCard", () => {
  it("summarises the task and selects it from the summary", () => {
    const task = taskFor(
      agent("a1", { thinkingOptionId: "high", cwd: "/code/ait" }),
    ) satisfies BoardTask;
    const { getByTestId, getByText, queryByText, onSelect } = renderCard(
      { ...task, workspaceName: "feature", branchName: "feat/board" },
      { iconDataUri: "data:image/png;base64,AA" },
    );

    const summary = getByTestId("task-summary");
    expect(summary.getAttribute("aria-label")).toBe("Task a1, Done");
    expect(getByText("ait › feature")).toBeTruthy();
    expect(getByTestId("project-icon").textContent).toBe("AI");
    expect(getByTestId("project-icon").dataset.icon).toBe("data:image/png;base64,AA");
    expect(getByText("gpt-5")).toBeTruthy();
    expect(getByText("high")).toBeTruthy();
    expect(getByText("feat/board")).toBeTruthy();
    expect(getByText("Studio Mac")).toBeTruthy();
    expect(queryByText("Read-only")).toBeNull();
    expect(h.providerIcon).toHaveBeenCalledWith("codex", "local");

    fireEvent.click(summary);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(task.key);
  });

  it("outlines the card while its summary is hovered", () => {
    const { getByTestId } = renderCard(taskFor(agent("a1")));
    const card = getByTestId("task-card-local-a1");
    const resting = card.style.borderTopColor;

    hover(getByTestId("task-summary"), "enter");
    expect(card.style.borderTopColor).not.toBe(resting);
    hover(getByTestId("task-summary"), "leave");
    expect(card.style.borderTopColor).toBe(resting);
  });

  it("falls back to the runtime model, then the provider, and to the default title", () => {
    const runtime = taskFor(
      agent("a1", {
        title: "",
        model: null,
        runtimeInfo: { model: "runtime-model", thinkingOptionId: "low" },
      } as Partial<Agent>),
    );
    const first = renderCard(runtime);
    expect(first.getByText("runtime-model")).toBeTruthy();
    expect(first.getByText("low")).toBeTruthy();
    expect(first.getByText("ait")).toBeTruthy();
    expect(first.getByTestId("task-summary").getAttribute("aria-label")).toBe("New session, Done");
    first.unmount();

    const bare = renderCard(taskFor(agent("a2", { model: null })));
    expect(bare.getByText("codex")).toBeTruthy();
  });

  it("marks an offline host and refuses actions while disconnected", () => {
    const task = taskFor(agent("a1", { status: "running" }));
    const { getByText, getByTestId } = renderCard(task, { online: false });

    expect(getByText("Studio Mac · Offline")).toBeTruthy();
    expect(getByTestId("task-inline-stop").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(getByTestId("task-inline-stop"));
    expect(h.client.current!.cancelAgent).not.toHaveBeenCalled();
  });

  it("stops a running task through the host client", async () => {
    const task = taskFor(agent("a1", { status: "running" }));
    const { getByTestId, queryByTestId } = renderCard(task);

    expect(queryByTestId("task-inline-mark-read")).toBeNull();
    expect(queryByTestId("task-inline-archive")).toBeNull();
    fireEvent.click(getByTestId("task-inline-stop"));
    await waitFor(() => expect(h.client.current!.cancelAgent).toHaveBeenCalledWith("a1"));
  });

  it("marks a finished task as reviewed instead of offering archive", async () => {
    const task = taskFor(agent("a1", { requiresAttention: true, attentionReason: "finished" }));
    const { getByTestId, queryByTestId } = renderCard(task);

    expect(queryByTestId("task-inline-stop")).toBeNull();
    expect(queryByTestId("task-inline-archive")).toBeNull();
    fireEvent.click(getByTestId("task-inline-mark-read"));
    await waitFor(() => expect(h.client.current!.clearAgentAttention).toHaveBeenCalledWith("a1"));
    expect(h.archiveAgent).not.toHaveBeenCalled();
  });

  it("leaves open and archive to the detail pane", () => {
    const task = taskFor(agent("a1", { workspaceId: "ws-1" }));
    const { getByTestId, queryByTestId } = renderCard(task);

    expect(queryByTestId("task-inline-open")).toBeNull();
    expect(queryByTestId("task-inline-archive")).toBeNull();
    fireEvent.click(getByTestId("task-summary"));
    expect(h.navigateToAgent).not.toHaveBeenCalled();
  });

  it("opens the session or its workspace from the card's right-click menu", async () => {
    const task = taskFor(agent("a1", { workspaceId: "ws-1", status: "running" }));
    const { getByTestId, findByTestId, queryByTestId, onSelect } = renderCard(task);

    fireEvent.contextMenu(getByTestId("task-summary"));
    await findByTestId("task-context-menu-local-a1");
    expect(onSelect).not.toHaveBeenCalled();
    expect(getByTestId("task-menu-stop")).toBeTruthy();
    expect(queryByTestId("task-menu-archive")).toBeNull();

    fireEvent.click(getByTestId("task-menu-open-workspace"));
    expect(h.navigateToWorkspace).toHaveBeenCalledWith({ serverId: "local", workspaceId: "ws-1" });

    fireEvent.contextMenu(getByTestId("task-summary"));
    fireEvent.click(await findByTestId("task-menu-open"));
    expect(h.navigateToAgent).toHaveBeenCalledWith({
      serverId: "local",
      agentId: "a1",
      workspaceId: "ws-1",
      pin: true,
    });
  });

  it("archives a finished task from its menu", async () => {
    const task = taskFor(agent("a1", { workspaceId: "ws-1" }));
    const { getByTestId, findByTestId } = renderCard(task);

    fireEvent.contextMenu(getByTestId("task-summary"));
    fireEvent.click(await findByTestId("task-menu-archive"));
    await waitFor(() =>
      expect(h.archiveAgent).toHaveBeenCalledWith({ serverId: "local", agentId: "a1" }),
    );
  });

  it("shows pending approvals with the live client and routes their links", () => {
    const task = taskFor(
      agent("a1", { status: "running", pendingPermissions: [permission("p1"), permission("p2")] }),
    );
    const { getByTestId, getAllByText, onSelect } = renderCard(task);

    expect(getByTestId("permission-p1").dataset.agent).toBe("a1");
    expect(getByTestId("permission-p1").dataset.connected).toBe("yes");
    expect(getByTestId("permission-p2")).toBeTruthy();

    fireEvent.click(getAllByText("details")[0]);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(task.key);
    fireEvent.click(getAllByText("session")[0]);
    expect(h.navigateToAgent).toHaveBeenCalledTimes(1);
  });

  it("withholds the client from approvals while the host is offline", () => {
    const task = taskFor(
      agent("a1", { status: "running", pendingPermissions: [permission("p1")] }),
    );
    const { getByTestId } = renderCard(task, { online: false });

    expect(getByTestId("permission-p1").dataset.connected).toBe("no");
  });

  it("hides approvals and actions on a read-only observed task", () => {
    const task = taskFor(
      agent("child", {
        management: "observed",
        status: "running",
        pendingPermissions: [permission("p1")],
      } as Partial<Agent>),
    );
    const { getByText, queryByTestId } = renderCard(task);

    expect(getByText("Read-only")).toBeTruthy();
    expect(queryByTestId("permission-p1")).toBeNull();
    expect(queryByTestId("task-inline-stop")).toBeNull();
    expect(queryByTestId("task-inline-open")).toBeNull();
  });

  it("shows the last error of a failed task", () => {
    const failed = taskFor(agent("a1", { status: "error", lastError: "Provider crashed" }));
    expect(failed.ownBucket).toBe("failed");
    const { getByText } = renderCard(failed);
    expect(getByText("Provider crashed")).toBeTruthy();
  });

  it("does not repeat a stale error once the task is no longer failed", () => {
    const recovered = taskFor(agent("a1", { lastError: "Provider crashed" }));
    const { queryByText } = renderCard(recovered);
    expect(queryByText("Provider crashed")).toBeNull();
  });

  it("expands subtasks and selects one", () => {
    const parent = agent("parent");
    const children = [
      agent("c1", { parentAgentId: "parent", title: "Child one" }),
      agent("c2", { parentAgentId: "parent", title: "" }),
    ];
    const task = taskFor(parent, children);
    const { getByTestId, queryByTestId, getByText, onSelect } = renderCard(task);

    const toggle = getByTestId("task-inline-children");
    expect(toggle.textContent).toBe("2 subtasks");
    expect(queryByTestId("task-inline-child-c1")).toBeNull();

    fireEvent.click(toggle);
    expect(getByText("Child one")).toBeTruthy();
    expect(getByTestId("task-inline-child-c2").textContent).toBe("New session");

    fireEvent.click(getByTestId("task-inline-child-c1"));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(taskKey("local", "c1"));

    fireEvent.click(toggle);
    expect(queryByTestId("task-inline-child-c1")).toBeNull();
  });

  it("omits the subtask section when the board lists children separately", () => {
    const task = taskFor(agent("parent"), [agent("c1", { parentAgentId: "parent" })]);
    const { queryByTestId } = renderCard(task, { showChildren: false });
    expect(queryByTestId("task-inline-children")).toBeNull();
  });

  it("shows when an open turn started and keeps its elapsed time ticking", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const startedAt = new Date(2026, 0, 5, 9, 7, 0);
    vi.setSystemTime(startedAt.getTime() + 65_000);
    const task = taskFor(
      agent("a1", {
        status: "running",
        turn: { phase: "open", startedAt } as Agent["turn"],
      }),
    );
    const { getByText, queryByText, unmount } = renderCard(task);

    expect(getByText("09:07")).toBeTruthy();
    expect(getByText("1m 5s")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(2_000); // virtual time
    });
    expect(getByText("1m 7s")).toBeTruthy();
    expect(queryByText("1m 5s")).toBeNull();

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows the last activity as a relative time when no turn is open", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 0, 5, 12, 0, 0));
    const recent = taskFor(agent("a1", { lastActivityAt: new Date(2026, 0, 5, 12, 0, 0) }));
    const first = renderCard(recent);
    expect(first.getByText("just now")).toBeTruthy();
    first.unmount();

    const older = taskFor(agent("a2", { lastActivityAt: new Date(2026, 0, 5, 9, 0, 0) }));
    const second = renderCard(older);
    expect(second.getByText("3h")).toBeTruthy();
  });
});
