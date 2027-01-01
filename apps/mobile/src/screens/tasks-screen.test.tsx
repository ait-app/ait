// @vitest-environment jsdom
import React from "react";
import { act, cleanup, configure, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_HOSTS_OPTION_ID } from "@/components/hosts/host-picker-constants";
import { i18n } from "@/i18n/i18next";
import { taskKey, type BoardTask } from "@/task-board/model";
import { TasksScreen } from "./tasks-screen";

// Role queries otherwise compute styles for every ancestor of every element, which dominates
// these tests on a loaded machine. Nothing rendered here is hidden through CSS.
configure({ defaultHidden: true });

const h = vi.hoisted(() => ({
  focused: { current: true },
  board: { current: {} as Record<string, unknown> },
  push: vi.fn(),
  icons: new Map<string, string | null>(),
}));

vi.mock("@react-navigation/native", () => ({ useIsFocused: () => h.focused.current }));
vi.mock("expo-router", () => ({ router: { push: h.push } }));
vi.mock("@/task-board/use-task-board", () => ({ useTaskBoard: () => h.board.current }));
vi.mock("@/projects/icons", () => ({ useProjectIcons: () => h.icons }));
vi.mock("@/task-board/task-status", () => ({ TaskStatusIcon: () => null }));
vi.mock("@/components/headers/menu-header", () => ({
  SidebarMenuToggle: () => null,
}));
vi.mock("@/components/headers/screen-header", () => ({
  ScreenHeader: ({ left }: { left: React.ReactNode }) => left,
}));
vi.mock("@/runtime/host-runtime", () => ({ isSharedResourceHost: () => false }));
vi.mock("@/git/pull-request-panel/github-work", () => ({
  GithubWork: () => <div data-testid="github-work" />,
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading-spinner" />,
}));
// The shared icon stub lacks the board's lane and panel icons.
vi.mock("lucide-react-native", async (importOriginal) => {
  const Icon = () => null;
  return {
    ...(await importOriginal<typeof import("lucide-react-native")>()),
    PanelRight: Icon,
    ChevronsLeft: Icon,
    ChevronsRight: Icon,
  };
});
vi.mock("@/components/headers/header-toggle-button", () => ({
  HeaderToggleButton: ({
    children,
    onPress,
    testID,
    disabled,
    accessibilityLabel,
    ...rest
  }: {
    children: React.ReactNode;
    onPress: () => void;
    testID: string;
    disabled?: boolean;
    accessibilityLabel: string;
    "aria-pressed"?: boolean;
  }) => (
    <button
      type="button"
      data-testid={testID}
      aria-label={accessibilityLabel}
      aria-pressed={rest["aria-pressed"]}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/components/hosts/host-filter", () => ({
  HostFilter: ({
    hosts,
    selectedHost,
    onSelectHost,
    triggerTestID,
  }: {
    hosts: { serverId: string; label: string }[];
    selectedHost: string;
    onSelectHost: (serverId: string) => void;
    triggerTestID: string;
  }) => (
    <select
      data-testid={triggerTestID}
      value={selectedHost}
      onChange={(event) => onSelectHost(event.target.value)}
    >
      <option value={ALL_HOSTS_OPTION_ID}>All hosts</option>
      {hosts.map((host) => (
        <option key={host.serverId} value={host.serverId}>
          {host.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    value,
    options,
    onChange,
    triggerTestID,
    label,
  }: {
    value: string;
    options: { id: string; value: string; label: string; description?: string }[];
    onChange: (value: string) => void;
    triggerTestID: string;
    label: string;
  }) => (
    <select
      aria-label={label}
      data-testid={triggerTestID}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.id} value={option.value} data-description={option.description}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("@/components/ui/search-field", () => ({
  SearchField: ({
    value,
    onChangeText,
    placeholder,
    testID,
  }: {
    value: string;
    onChangeText: (text: string) => void;
    placeholder: string;
    testID: string;
  }) => (
    <input
      data-testid={testID}
      placeholder={placeholder}
      value={value}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    children,
    header,
    onClose,
    testID,
  }: {
    visible: boolean;
    children: React.ReactNode;
    header: { title: string };
    onClose: () => void;
    testID: string;
  }) =>
    visible ? (
      <div role="dialog" aria-label={header.title} data-testid={testID}>
        <button type="button" onClick={onClose}>
          dismiss {header.title}
        </button>
        {children}
      </div>
    ) : null,
}));
vi.mock("@/task-board/task-card", () => ({
  TaskCard: ({
    task,
    selected,
    online,
    showChildren,
    iconDataUri,
    onSelect,
  }: {
    task: { key: string; agent: { id: string; title: string } };
    selected: boolean;
    online: boolean;
    showChildren: boolean;
    iconDataUri?: string | null;
    onSelect: (key: string) => void;
  }) => (
    <button
      type="button"
      data-testid={`task-card-${task.agent.id}`}
      aria-pressed={selected}
      data-online={online}
      data-show-children={showChildren}
      data-icon={iconDataUri ?? ""}
      onClick={() => onSelect(task.key)}
    >
      {task.agent.title}
    </button>
  ),
}));
vi.mock("@/task-board/task-detail", () => ({
  TaskDetail: ({
    task,
    parent,
    showHeader,
    online,
    onSelect,
    onClose,
  }: {
    task: { agent: { id: string; parentAgentId?: string; serverId: string } };
    parent?: { key: string; agent: { id: string } };
    showHeader: boolean;
    online: boolean;
    onSelect: (key: string) => void;
    onClose: () => void;
  }) => (
    <aside
      data-testid="task-detail"
      data-task={task.agent.id}
      data-parent={parent?.agent.id ?? ""}
      data-show-header={showHeader}
      data-online={online}
    >
      {parent ? (
        <button type="button" onClick={() => onSelect(parent.key)}>
          open parent
        </button>
      ) : null}
      <button type="button" onClick={onClose}>
        close detail
      </button>
    </aside>
  ),
}));

function task(
  serverId: string,
  id: string,
  bucket: BoardTask["bucket"],
  overrides: Partial<BoardTask> & { parentAgentId?: string; activityAt?: number } = {},
): BoardTask {
  const { parentAgentId, ...rest } = overrides;
  return {
    key: taskKey(serverId, id),
    agent: {
      id,
      serverId,
      title: `Task ${id}`,
      provider: "codex",
      model: "gpt-5",
      parentAgentId,
    } as unknown as BoardTask["agent"],
    hostLabel: serverId === "local" ? "Local" : "Remote",
    projectKey: taskKey(serverId, "p1"),
    projectName: "Alpha",
    workspaceName: "main",
    ownBucket: bucket,
    bucket,
    activityAt: 1,
    children: [],
    ...rest,
  };
}

function setBoard(roots: BoardTask[], overrides: Record<string, unknown> = {}) {
  const byKey = new Map<string, BoardTask>();
  const visit = (entry: BoardTask) => {
    byKey.set(entry.key, entry);
    entry.children.forEach(visit);
  };
  roots.forEach(visit);
  h.board.current = {
    roots,
    byKey,
    hosts: [
      { serverId: "local", label: "Local" },
      { serverId: "remote", label: "Remote" },
    ],
    statuses: new Map([
      ["local", "online"],
      ["remote", "offline"],
    ]),
    unavailableHosts: [],
    allUnavailable: false,
    isInitialLoad: false,
    refresh: vi.fn(async () => {}),
    ...overrides,
  };
}

/** Delivers the layout event react-native-web would raise once the element has this width. */
function layout(element: HTMLElement, width: number) {
  const handler = (
    element as unknown as {
      __reactLayoutHandler?: (event: { nativeEvent: { layout: { width: number } } }) => void;
    }
  ).__reactLayoutHandler;
  if (!handler) throw new Error("Element has no layout handler");
  act(() => handler({ nativeEvent: { layout: { width } } }));
}

function renderBoard(width = 1600) {
  const view = render(<TasksScreen />);
  layout(view.getByTestId("task-board"), width);
  return view;
}

function cardIds(lane: HTMLElement): string[] {
  return within(lane)
    .queryAllByTestId(/^task-card-/)
    .map((card) => card.dataset.testid!.replace("task-card-", ""));
}

const tasks = () => [
  task("local", "ask", "needs_input", { activityAt: 40 }),
  task("local", "run", "running", { activityAt: 30 }),
  task("remote", "fail", "failed", {
    activityAt: 20,
    projectKey: taskKey("remote", "p2"),
    projectName: "Beta",
  }),
  task("local", "old", "done", { activityAt: 10 }),
  task("local", "new", "done", { activityAt: 50 }),
];

beforeEach(async () => {
  await i18n.changeLanguage("en");
  h.focused.current = true;
  h.icons = new Map();
  setBoard(tasks());
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("TasksScreen states", () => {
  it("renders nothing but its container while the screen is not focused", () => {
    h.focused.current = false;
    const view = render(<TasksScreen />);
    expect(view.queryByTestId("task-board")).toBeNull();
    expect(view.queryByText("Task overview")).toBeNull();
  });

  it("keeps GitHub selected after a layout remount", () => {
    const view = renderBoard();
    fireEvent.click(view.getByTestId("task-board-github"));
    view.unmount();
    const next = render(<TasksScreen />);
    expect(next.getByTestId("github-work")).toBeTruthy();
    fireEvent.click(next.getByTestId("task-board-board"));
  });

  it("switches to GitHub inside tasks and preserves the board search", () => {
    const view = renderBoard();
    fireEvent.change(view.getByTestId("task-board-search"), { target: { value: "run" } });
    fireEvent.click(view.getByTestId("task-board-github"));
    expect(view.getByTestId("github-work")).toBeTruthy();
    expect(view.queryByTestId("task-board-toolbar")).toBeNull();
    expect(h.push).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("task-board-board"));
    expect(view.getByDisplayValue("run")).toBeTruthy();
  });

  it("shows a loading state during the first directory load", () => {
    setBoard([], { isInitialLoad: true });
    const view = renderBoard();
    expect(view.getByTestId("loading-spinner")).toBeTruthy();
    expect(view.getByText("Loading tasks…")).toBeTruthy();
    expect(view.queryByTestId("task-board-empty")).toBeNull();
  });

  it("invites creating a task when there are none", () => {
    setBoard([]);
    const view = renderBoard();
    const empty = view.getByTestId("task-board-empty");
    expect(within(empty).getByText("Your tasks, in one place")).toBeTruthy();
    expect((view.getByTestId("task-board-details-toggle") as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(within(empty).getByRole("button", { name: "New task" }));
    expect(h.push).toHaveBeenCalledWith("/new");
    fireEvent.click(view.getByTestId("task-board-new"));
    expect(h.push).toHaveBeenCalledTimes(2);
  });

  it("names the unreachable hosts and retries instead of presenting an empty board", () => {
    const refresh = vi.fn(async () => {});
    setBoard([], {
      allUnavailable: true,
      unavailableHosts: [{ serverId: "remote", label: "Remote" }],
      refresh,
    });
    const view = renderBoard();
    expect(view.queryByTestId("task-board-empty")).toBeNull();
    expect(view.getAllByText("Unavailable hosts: Remote. Showing last known state.")).toHaveLength(
      2,
    );
    for (const button of view.getAllByRole("button", { name: "Retry" })) fireEvent.click(button);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("keeps the last known tasks visible under an unavailable-host notice", () => {
    setBoard(tasks(), { unavailableHosts: [{ serverId: "remote", label: "Remote" }] });
    const view = renderBoard();
    expect(within(view.getByTestId("task-board-notice")).getByText(/Remote/)).toBeTruthy();
    expect(view.getByTestId("task-card-fail").dataset.online).toBe("false");
    expect(view.getByTestId("task-card-run").dataset.online).toBe("true");
  });
});

describe("TasksScreen board", () => {
  it("sorts tasks into lanes by state, most recent first", () => {
    const view = renderBoard();
    expect(view.getByText("Total 5 tasks")).toBeTruthy();
    expect(cardIds(view.getByTestId("task-lane-needs_action"))).toEqual(["ask"]);
    expect(cardIds(view.getByTestId("task-lane-running"))).toEqual(["run"]);
    expect(cardIds(view.getByTestId("task-lane-review"))).toEqual(["fail"]);
    expect(cardIds(view.getByTestId("task-lane-done"))).toEqual(["new", "old"]);
  });

  it("shows the task overview title only once, in the navigation header", () => {
    const view = renderBoard();
    expect(view.getAllByText("Task overview")).toHaveLength(1);
    expect(view.getByTestId("task-board-toolbar")).toBeTruthy();
  });

  it("caps the done lane at five tasks until the user shows all", () => {
    setBoard(
      Array.from({ length: 7 }, (_, index) =>
        task("local", `d${index}`, "done", { activityAt: 100 - index }),
      ),
    );
    const view = renderBoard();
    expect(cardIds(view.getByTestId("task-lane-done"))).toHaveLength(5);
    fireEvent.click(view.getByText("Show all 7"));
    expect(cardIds(view.getByTestId("task-lane-done"))).toHaveLength(7);
    fireEvent.click(view.getByText("Show fewer"));
    expect(cardIds(view.getByTestId("task-lane-done"))).toHaveLength(5);
  });

  it("offers no done toggle when the lane fits", () => {
    const view = renderBoard();
    expect(view.queryByTestId("task-done-toggle")).toBeNull();
  });

  it("passes each card its project icon", () => {
    h.icons = new Map([[taskKey("local", "p1"), "data:image/png;base64,AA"]]);
    const view = renderBoard();
    expect(view.getByTestId("task-card-run").dataset.icon).toBe("data:image/png;base64,AA");
    expect(view.getByTestId("task-card-fail").dataset.icon).toBe("");
  });

  it("collapses a lane to its title and count and expands it again", () => {
    const view = renderBoard();
    fireEvent.click(view.getByTestId("task-collapse-done"));
    const lane = view.getByTestId("task-lane-done");
    expect(cardIds(lane)).toEqual([]);
    expect(within(lane).getByText("Done 2")).toBeTruthy();
    fireEvent.click(view.getByTestId("task-expand-done"));
    expect(cardIds(view.getByTestId("task-lane-done"))).toEqual(["new", "old"]);
  });

  it("filters by search text and says when nothing matches", () => {
    const view = renderBoard();
    fireEvent.change(view.getByTestId("task-board-search"), { target: { value: "Task run" } });
    expect(view.getByText("Total 1 tasks")).toBeTruthy();
    expect(cardIds(view.getByTestId("task-lane-running"))).toEqual(["run"]);
    expect(within(view.getByTestId("task-lane-done")).getByText("No tasks here")).toBeTruthy();

    fireEvent.change(view.getByTestId("task-board-search"), { target: { value: "zzz" } });
    expect(within(view.getByTestId("task-lane-done")).getByText("No matching tasks")).toBeTruthy();
  });

  it("toggles whether cards list their subtasks", () => {
    const view = renderBoard();
    expect(view.getByTestId("task-card-run").dataset.showChildren).toBe("true");
    fireEvent.click(view.getByTestId("task-board-subtasks"));
    expect(view.getByTestId("task-card-run").dataset.showChildren).toBe("false");
    expect(view.getByTestId("task-board-subtasks").getAttribute("aria-pressed")).toBe("false");
  });
});

describe("TasksScreen filters", () => {
  it("scopes the board to a host and a project and resets again", () => {
    const view = renderBoard();
    fireEvent.click(view.getByTestId("task-board-filters"));
    const sheet = view.getByTestId("task-board-filter-sheet");
    const projectOptions = () =>
      Array.from((view.getByTestId("task-board-project-filter") as HTMLSelectElement).options).map(
        (option) => option.textContent,
      );
    expect(projectOptions()).toEqual(["All projects", "Alpha", "Beta"]);

    fireEvent.change(view.getByTestId("task-board-host-filter"), { target: { value: "remote" } });
    expect(projectOptions()).toEqual(["All projects", "Beta"]);
    expect(view.getByText("Remote 1 tasks")).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "Show 1 tasks" })).toBeTruthy();
    expect(cardIds(view.getByTestId("task-lane-review"))).toEqual(["fail"]);
    expect(cardIds(view.getByTestId("task-lane-done"))).toEqual([]);

    fireEvent.change(view.getByTestId("task-board-project-filter"), {
      target: { value: taskKey("remote", "p2") },
    });
    expect(view.getByText("Remote / Beta 1 tasks")).toBeTruthy();
    expect(view.getByTestId("task-board-filters").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(within(sheet).getByRole("button", { name: "Reset filters" }));
    expect(view.getByText("Total 5 tasks")).toBeTruthy();
    expect(view.getByTestId("task-board-filters").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(within(sheet).getByRole("button", { name: "Show 5 tasks" }));
    expect(view.queryByTestId("task-board-filter-sheet")).toBeNull();
  });

  it("sorts by oldest activity on request and marks the board as filtered", () => {
    const view = renderBoard();
    fireEvent.click(view.getByTestId("task-board-filters"));
    fireEvent.change(view.getByTestId("task-board-sort"), { target: { value: "oldest" } });
    expect(cardIds(view.getByTestId("task-lane-done"))).toEqual(["old", "new"]);
    expect(view.getByTestId("task-board-filters").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(view.getByRole("button", { name: "dismiss Filters" }));
    expect(view.queryByTestId("task-board-filter-sheet")).toBeNull();
  });

  it("hides the host filter with a single host and drops a filter whose host disappeared", () => {
    const view = renderBoard();
    fireEvent.click(view.getByTestId("task-board-filters"));
    fireEvent.change(view.getByTestId("task-board-host-filter"), { target: { value: "remote" } });
    expect(view.getByText("Remote 1 tasks")).toBeTruthy();

    setBoard(
      tasks().filter((entry) => entry.agent.serverId === "local"),
      {
        hosts: [{ serverId: "local", label: "Local" }],
      },
    );
    view.rerender(<TasksScreen />);
    expect(view.queryByTestId("task-board-host-filter")).toBeNull();
    expect(view.getByText("Total 4 tasks")).toBeTruthy();
  });
});

describe("TasksScreen details", () => {
  it("shows the selected task beside the board when there is room", () => {
    const view = renderBoard(1600);
    fireEvent.click(view.getByTestId("task-card-fail"));
    const detail = view.getByTestId("task-detail");
    expect(detail.dataset.task).toBe("fail");
    expect(detail.dataset.showHeader).toBe("true");
    expect(detail.dataset.online).toBe("false");
    expect(view.queryByTestId("task-detail-sheet")).toBeNull();
    expect(view.getByTestId("task-card-fail").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(detail).getByRole("button", { name: "close detail" }));
    expect(view.queryByTestId("task-detail")).toBeNull();
  });

  it("opens details in a sheet when the board has no room for a side panel", () => {
    const view = renderBoard(1000);
    fireEvent.click(view.getByTestId("task-card-run"));
    const sheet = view.getByTestId("task-detail-sheet");
    expect(within(sheet).getByTestId("task-detail").dataset.showHeader).toBe("false");
    fireEvent.click(within(sheet).getByRole("button", { name: "dismiss Task details" }));
    expect(view.queryByTestId("task-detail")).toBeNull();
  });

  it("toggles details for the first visible task from the toolbar", () => {
    const view = renderBoard();
    const toggle = view.getByTestId("task-board-details-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    // The most urgent task leads the board.
    expect(view.getByTestId("task-detail").dataset.task).toBe("ask");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(view.queryByTestId("task-detail")).toBeNull();
  });

  it("links a subtask's details to its parent and follows that link", () => {
    const child = task("local", "child", "running", { parentAgentId: "parent" });
    const parent = task("local", "parent", "running");
    setBoard([child, parent]);
    const view = renderBoard();
    fireEvent.click(view.getByTestId("task-card-parent"));
    expect(view.getByTestId("task-detail").dataset.parent).toBe("");
    fireEvent.click(view.getByTestId("task-card-child"));
    expect(view.getByTestId("task-detail").dataset.parent).toBe("parent");
    fireEvent.click(view.getByRole("button", { name: "open parent" }));
    expect(view.getByTestId("task-detail").dataset.task).toBe("parent");
  });

  it("closes the details when the selected task leaves the board", () => {
    const view = renderBoard();
    fireEvent.click(view.getByTestId("task-card-run"));
    expect(view.getByTestId("task-detail")).toBeTruthy();
    setBoard(tasks().filter((entry) => entry.agent.id !== "run"));
    view.rerender(<TasksScreen />);
    expect(view.queryByTestId("task-detail")).toBeNull();
  });
});

describe("TasksScreen compact layout", () => {
  it("shows one lane at a time behind tabs with their counts", () => {
    const view = renderBoard(500);
    expect(view.getByTestId("task-tab-done").textContent).toBe("Done 2");
    expect(view.getByTestId("task-lane-needs_action")).toBeTruthy();
    expect(view.queryByTestId("task-lane-done")).toBeNull();
    // Lanes cannot be collapsed when only one is on screen.
    expect(view.queryByTestId("task-collapse-needs_action")).toBeNull();

    fireEvent.click(view.getByTestId("task-tab-done"));
    expect(cardIds(view.getByTestId("task-lane-done"))).toEqual(["new", "old"]);
    expect(view.queryByTestId("task-lane-needs_action")).toBeNull();

    fireEvent.click(view.getByTestId("task-card-old"));
    expect(view.getByTestId("task-detail-sheet")).toBeTruthy();
    expect(view.getByTestId("task-board-search")).toBeTruthy();
  });
});
