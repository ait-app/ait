// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutChangeEvent } from "react-native";
import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import "@/i18n/i18next";
import { AgentList } from "./agent-list";

const layout = vi.hoisted(() => ({
  isCompact: false,
  onLayout: null as ((event: LayoutChangeEvent) => void) | null,
}));

vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => layout.isCompact }));
vi.mock("@/components/provider-icons", () => ({ getProviderIcon: () => () => null }));
const hosts = vi.hoisted(() => ({
  // Hosts with a live client, by server id.
  clients: {} as Record<string, object>,
  archiveAgent: vi.fn(),
  navigateToAgent: vi.fn(),
}));

vi.mock("@/hooks/use-archive-agent", () => ({
  useArchiveAgent: () => ({ archiveAgent: hosts.archiveAgent }),
}));
vi.mock("@/stores/session-store", () => {
  const getState = () => ({
    sessions: Object.fromEntries(
      Object.entries(hosts.clients).map(([serverId, client]) => [serverId, { client }]),
    ),
  });
  return {
    useSessionStore: Object.assign(
      (select: (state: ReturnType<typeof getState>) => unknown) => select(getState()),
      { getState },
    ),
  };
});
vi.mock("@/navigation/navigate-to-agent", () => ({ navigateToAgent: hosts.navigateToAgent }));
// jsdom has no layout, so the list renders its rows directly and the test reports its width.
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    FlatList: ({
      data,
      renderItem,
      onLayout,
      ListHeaderComponent,
    }: {
      ListHeaderComponent?: React.ReactNode;
      data: { key: string }[];
      renderItem: (info: { item: { key: string } }) => React.ReactNode;
      onLayout: (event: LayoutChangeEvent) => void;
    }) => {
      layout.onLayout = onLayout;
      return (
        <div>
          {ListHeaderComponent}
          {data.map((item) => (
            <React.Fragment key={item.key}>{renderItem({ item })}</React.Fragment>
          ))}
        </div>
      );
    },
  };
});

const agent = {
  id: "agent-1",
  serverId: "host-1",
  serverLabel: "Build host",
  title: "Fix the login flow",
  status: "idle",
  provider: "codex",
  lastActivityAt: new Date(),
  projectPlacement: {
    projectName: "ait",
    workspaceName: "main",
    checkout: { currentBranch: "fix/login" },
  },
} as unknown as AggregatedAgent;

function reportListWidth(width: number) {
  act(() => {
    layout.onLayout?.({
      nativeEvent: { layout: { x: 0, y: 0, width, height: 600 } },
    } as LayoutChangeEvent);
  });
}

// Only the stacked row joins its meta fields with separators.
function isStacked() {
  return screen.queryAllByText("·").length > 0;
}

beforeEach(() => {
  layout.isCompact = false;
  layout.onLayout = null;
  hosts.clients = {};
  hosts.archiveAgent.mockReset().mockResolvedValue(undefined);
  hosts.navigateToAgent.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("AgentList row layout", () => {
  it("uses the form factor until the list has been measured", () => {
    layout.isCompact = true;
    render(<AgentList agents={[agent]} showHostColumn />);
    expect(isStacked()).toBe(true);
    cleanup();
    layout.isCompact = false;
    render(<AgentList agents={[agent]} showHostColumn />);
    expect(isStacked()).toBe(false);
  });

  it("stacks rows in a list too narrow for the host, project, branch and time columns", () => {
    render(<AgentList agents={[agent]} showHostColumn />);
    reportListWidth(660);
    expect(isStacked()).toBe(true);
    expect(screen.getByTestId("agent-row-title-host-1-agent-1").textContent).toBe(
      "Fix the login flow",
    );
    expect(screen.getByText("Build host")).toBeTruthy();
    reportListWidth(1000);
    expect(isStacked()).toBe(false);
    expect(screen.getByText("Build host")).toBeTruthy();
  });

  it("keeps the wide row at a width that only fits it without the host column", () => {
    render(<AgentList agents={[agent]} />);
    reportListWidth(760);
    expect(isStacked()).toBe(false);
    cleanup();
    render(<AgentList agents={[agent]} showHostColumn />);
    reportListWidth(760);
    expect(isStacked()).toBe(true);
  });
});

describe("AgentList column header", () => {
  it("labels the project, host, branch and time columns on the wide layout", () => {
    render(<AgentList agents={[agent]} showHostColumn />);
    reportListWidth(1000);
    const header = screen.getByTestId("agent-list-column-header");
    const labels = Array.from(header.querySelectorAll("div, span"))
      .filter((node) => node.children.length === 0)
      .map((node) => node.textContent);
    expect(labels).toEqual(["Session", "Project", "Host", "Branch", "Last active"]);
  });

  it("leaves out the host label without a host column", () => {
    render(<AgentList agents={[agent]} />);
    reportListWidth(1000);
    expect(screen.queryByText("Host")).toBeNull();
    expect(screen.getByText("Project")).toBeTruthy();
  });

  it("has no header on the stacked layout", () => {
    render(<AgentList agents={[agent]} showHostColumn />);
    reportListWidth(660);
    expect(screen.queryByTestId("agent-list-column-header")).toBeNull();
  });
});

describe("AgentList date sections", () => {
  it("groups sessions under headings from today back to older, whatever order they arrive in", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 5, 15, 12, 0, 0));
    const session = (title: string, daysAgo: number, hour = 9) =>
      ({
        ...agent,
        id: title,
        title,
        lastActivityAt: new Date(2026, 5, 15 - daysAgo, hour, 0, 0),
      }) as unknown as AggregatedAgent;
    const { container } = render(
      <AgentList
        agents={[
          session("six weeks ago", 45),
          session("late last night", 1, 23),
          session("this morning", 0),
          session("three weeks ago", 20),
          session("a week ago", 7),
          session("a month ago", 30),
          session("two days ago", 2),
          session("eight days ago", 8),
        ]}
      />,
    );
    const text = container.textContent ?? "";
    const order = [
      "Today",
      "this morning",
      "Yesterday",
      "late last night",
      "This week",
      "a week ago",
      "two days ago",
      "This month",
      "three weeks ago",
      "a month ago",
      "eight days ago",
      "Older",
      "six weeks ago",
    ];
    const positions = order.map((label) => text.indexOf(label));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual(positions.toSorted((a, b) => a - b));
  });

  it("shows no heading for a section without sessions", () => {
    render(<AgentList agents={[agent]} />);
    expect(screen.getByText("Today")).toBeTruthy();
    for (const heading of ["Yesterday", "This week", "This month", "Older"]) {
      expect(screen.queryByText(heading)).toBeNull();
    }
  });
});

describe("AgentList row badges", () => {
  it("marks archived sessions and sessions waiting on permissions", () => {
    render(<AgentList agents={[agent]} />);
    expect(screen.queryByText("Archived")).toBeNull();
    expect(screen.queryByText(/pending/)).toBeNull();
    cleanup();
    render(
      <AgentList
        agents={[
          {
            ...agent,
            archivedAt: new Date(),
            pendingPermissionCount: 2,
          } as unknown as AggregatedAgent,
        ]}
      />,
    );
    expect(screen.getByText("Archived")).toBeTruthy();
    expect(screen.getByText("2 pending")).toBeTruthy();
  });
});

describe("AgentList row actions", () => {
  const ROW = "agent-row-host-1-agent-1";

  /** Holds the row down past the long-press delay. */
  function longPress(row: HTMLElement) {
    vi.useFakeTimers();
    fireEvent.mouseDown(row, { button: 0 });
    act(() => {
      vi.advanceTimersByTime(1000); // virtual time
    });
    fireEvent.mouseUp(row, { button: 0 });
    vi.useRealTimers();
  }

  /** A complete press; a bare click right after a long press is swallowed as its tail. */
  function press(row: HTMLElement) {
    fireEvent.mouseDown(row, { button: 0 });
    fireEvent.mouseUp(row, { button: 0 });
    fireEvent.click(row);
  }

  function renderRow(overrides: Partial<AggregatedAgent> = {}) {
    render(<AgentList agents={[{ ...agent, ...overrides } as AggregatedAgent]} />);
    return screen.getByTestId(ROW);
  }

  it("opens the session, pinned, when its row is pressed", () => {
    const row = renderRow({ workspaceId: "ws-9" } as Partial<AggregatedAgent>);
    fireEvent.click(row);
    expect(hosts.navigateToAgent).toHaveBeenCalledWith({
      serverId: "host-1",
      agentId: "agent-1",
      workspaceId: "ws-9",
      pin: true,
    });
  });

  it("archives a settled session straight away on a long press", () => {
    hosts.clients = { "host-1": {} };
    longPress(renderRow());
    expect(hosts.archiveAgent).toHaveBeenCalledWith({ serverId: "host-1", agentId: "agent-1" });
    expect(screen.queryByTestId("agent-action-archive")).toBeNull();
  });

  it("asks before archiving a running session, and archives on confirmation", () => {
    hosts.clients = { "host-1": {} };
    const row = renderRow({ status: "running" } as Partial<AggregatedAgent>);
    longPress(row);
    expect(hosts.archiveAgent).not.toHaveBeenCalled();
    expect(
      screen.getByText("This agent is still running. Archiving it will stop the agent."),
    ).toBeTruthy();
    // The row behind the sheet does not navigate.
    press(row);
    expect(hosts.navigateToAgent).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("agent-action-archive"));
    expect(hosts.archiveAgent).toHaveBeenCalledWith({ serverId: "host-1", agentId: "agent-1" });
    // The sheet is gone (it fades out in the DOM): rows respond again.
    press(row);
    expect(hosts.navigateToAgent).toHaveBeenCalledOnce();
  });

  it("keeps a running session when the confirmation is cancelled", () => {
    hosts.clients = { "host-1": {} };
    const row = renderRow({ status: "running" } as Partial<AggregatedAgent>);
    longPress(row);
    fireEvent.click(screen.getByTestId("agent-action-cancel"));
    expect(hosts.archiveAgent).not.toHaveBeenCalled();
    press(row);
    expect(hosts.navigateToAgent).toHaveBeenCalledOnce();
  });

  it("explains that the host is offline instead of archiving", () => {
    longPress(renderRow());
    expect(hosts.archiveAgent).not.toHaveBeenCalled();
    expect(screen.getByText("Host offline")).toBeTruthy();
    fireEvent.click(screen.getByTestId("agent-action-archive"));
    expect(hosts.archiveAgent).not.toHaveBeenCalled();
    expect(screen.getByText("Host offline")).toBeTruthy();
  });

  it("stays quiet when the archive request times out", async () => {
    hosts.clients = { "host-1": {} };
    hosts.archiveAgent.mockRejectedValue(new Error("timed out"));
    longPress(renderRow());
    await act(async () => {});
    expect(hosts.archiveAgent).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("agent-action-archive")).toBeNull();
  });
});
