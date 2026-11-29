import { describe, expect, it, vi } from "vitest";
import {
  buildBulkCloseConfirmationMessage,
  classifyBulkClosableTabs,
  closeBulkWorkspaceTabs,
} from "@/screens/workspace/workspace-bulk-close";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";

function makeAgentTab(id: string): WorkspaceTabDescriptor {
  return {
    key: `agent_${id}`,
    tabId: `agent_${id}`,
    kind: "agent",
    target: { kind: "agent", agentId: id },
  };
}

function makeTerminalTab(id: string): WorkspaceTabDescriptor {
  return {
    key: `terminal_${id}`,
    tabId: `terminal_${id}`,
    kind: "terminal",
    target: { kind: "terminal", terminalId: id },
  };
}

function makeFileTab(path: string): WorkspaceTabDescriptor {
  return {
    key: `file_${path}`,
    tabId: `file_${path}`,
    kind: "file",
    target: { kind: "file", path },
  };
}

describe("workspace bulk close helpers", () => {
  it("classifies agent, terminal, and passive tabs for shared bulk close handling", () => {
    const groups = classifyBulkClosableTabs([
      makeAgentTab("a1"),
      makeTerminalTab("t1"),
      makeFileTab("/repo/README.md"),
    ]);

    expect(groups).toEqual({
      archiveAgentTabs: [{ tabId: "agent_a1", agentId: "a1" }],
      layoutOnlyAgentTabs: [],
      terminalTabs: [{ tabId: "terminal_t1", terminalId: "t1" }],
      otherTabs: [
        {
          tabId: "file_/repo/README.md",
          target: { kind: "file", path: "/repo/README.md" },
        },
      ],
    });
  });

  it("separates subagent tabs from agents that archive on close", () => {
    const groups = classifyBulkClosableTabs(
      [makeAgentTab("root"), makeAgentTab("child")],
      (agentId) => (agentId === "child" ? "layout-only" : "archive"),
    );

    expect(groups).toMatchObject({
      archiveAgentTabs: [{ tabId: "agent_root", agentId: "root" }],
      layoutOnlyAgentTabs: [{ tabId: "agent_child", agentId: "child" }],
    });
    expect(buildBulkCloseConfirmationMessage(groups)).toBe(
      "This will archive 1 agent(s) and close 1 tab(s).",
    );
  });

  it("describes mixed destructive bulk close operations in the confirmation copy", () => {
    const message = buildBulkCloseConfirmationMessage(
      classifyBulkClosableTabs([
        makeAgentTab("a1"),
        makeAgentTab("a2"),
        makeTerminalTab("t1"),
        makeFileTab("/repo/README.md"),
      ]),
    );

    expect(message).toBe(
      "This will archive 2 agent(s), close 1 terminal(s), and close 1 tab(s). Any running process in a closed terminal will be stopped immediately.",
    );
  });

  it("keeps terminal-only confirmations explicit about stopping running processes", () => {
    const message = buildBulkCloseConfirmationMessage(
      classifyBulkClosableTabs([makeTerminalTab("t1")]),
    );

    expect(message).toBe(
      "This will close 1 terminal(s). Any running process in a closed terminal will be stopped immediately.",
    );
  });

  it("closes all tabs immediately and fires one mixed closeItems RPC in the background", async () => {
    const groups = classifyBulkClosableTabs([
      makeAgentTab("a1"),
      makeTerminalTab("t1"),
      makeTerminalTab("t2"),
      makeFileTab("/repo/README.md"),
    ]);
    const closedTabIds: string[] = [];
    const cleanupCalls: Array<{ tabId: string; target?: WorkspaceTabDescriptor["target"] }> = [];
    const closeItems = vi.fn(async () => ({
      agents: [{ agentId: "a1", archivedAt: "2026-04-01T04:00:00.000Z" }],
      terminals: [
        { terminalId: "t1", success: true },
        { terminalId: "t2", success: false },
      ],
      requestId: "req-1",
    }));

    await closeBulkWorkspaceTabs({
      groups,
      client: { closeItems },
      closeTab: async (tabId, action) => {
        closedTabIds.push(tabId);
        await action();
      },
      closeWorkspaceTabWithCleanup: (input) => {
        cleanupCalls.push(input);
      },
      closeLayoutOnlyAgent: async () => {},
      removeTerminalFromCache: () => {},
      onBulkCloseFailed: () => {},
      logLabel: "all tabs",
    });

    expect(closeItems).toHaveBeenCalledTimes(1);
    expect(closeItems).toHaveBeenCalledWith({
      agentIds: ["a1"],
      terminalIds: ["t1", "t2"],
    });
    expect(closedTabIds).toEqual([
      "agent_a1",
      "terminal_t1",
      "terminal_t2",
      "file_/repo/README.md",
    ]);
    expect(cleanupCalls).toEqual([
      { tabId: "agent_a1", target: { kind: "agent", agentId: "a1" } },
      { tabId: "terminal_t1", target: { kind: "terminal", terminalId: "t1" } },
      { tabId: "terminal_t2", target: { kind: "terminal", terminalId: "t2" } },
      { tabId: "file_/repo/README.md", target: { kind: "file", path: "/repo/README.md" } },
    ]);
  });

  it("still closes all tabs when the mixed closeItems RPC fails", async () => {
    const groups = classifyBulkClosableTabs([
      makeAgentTab("a1"),
      makeTerminalTab("t1"),
      makeFileTab("/repo/README.md"),
    ]);
    const closedTabIds: string[] = [];
    const cleanupCalls: Array<{ tabId: string; target?: WorkspaceTabDescriptor["target"] }> = [];
    const warn = vi.fn();

    await closeBulkWorkspaceTabs({
      groups,
      client: {
        closeItems: async () => {
          throw new Error("rpc failed");
        },
      },
      closeTab: async (tabId, action) => {
        closedTabIds.push(tabId);
        await action();
      },
      closeWorkspaceTabWithCleanup: (input) => {
        cleanupCalls.push(input);
      },
      closeLayoutOnlyAgent: async () => {},
      removeTerminalFromCache: () => {},
      onBulkCloseFailed: () => {},
      warn,
      logLabel: "others",
    });

    await Promise.resolve();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(closedTabIds).toEqual(["agent_a1", "terminal_t1", "file_/repo/README.md"]);
    expect(cleanupCalls).toEqual([
      { tabId: "agent_a1", target: { kind: "agent", agentId: "a1" } },
      { tabId: "terminal_t1", target: { kind: "terminal", terminalId: "t1" } },
      { tabId: "file_/repo/README.md", target: { kind: "file", path: "/repo/README.md" } },
    ]);
  });

  it("closes subagent tabs without sending them to closeItems", async () => {
    const groups = classifyBulkClosableTabs(
      [makeAgentTab("root"), makeAgentTab("child")],
      (agentId) => (agentId === "child" ? "layout-only" : "archive"),
    );
    const closeItems = vi.fn(async () => ({ agents: [], terminals: [], requestId: "req-1" }));
    const preparedSubagents: string[] = [];
    const cleanedTabs: string[] = [];

    await closeBulkWorkspaceTabs({
      groups,
      client: { closeItems },
      closeTab: async (_tabId, action) => action(),
      removeTerminalFromCache: () => {},
      onBulkCloseFailed: () => {},
      closeLayoutOnlyAgent: async (agentId) => {
        preparedSubagents.push(agentId);
      },
      closeWorkspaceTabWithCleanup: ({ tabId }) => {
        cleanedTabs.push(tabId);
      },
      logLabel: "others",
    });

    expect(closeItems).toHaveBeenCalledWith({ agentIds: ["root"], terminalIds: [] });
    expect(preparedSubagents).toEqual(["child"]);
    expect(cleanedTabs).toEqual(["agent_child", "agent_root"]);
  });

  it("removes each terminal from the cache before closing its tab", async () => {
    const groups = classifyBulkClosableTabs([makeTerminalTab("t1"), makeTerminalTab("t2")]);
    const events: string[] = [];

    await closeBulkWorkspaceTabs({
      groups,
      client: { closeItems: vi.fn(async () => undefined) } as never,
      closeTab: async (_tabId, action) => action(),
      closeWorkspaceTabWithCleanup: ({ tabId }) => {
        events.push(`close:${tabId}`);
      },
      closeLayoutOnlyAgent: async () => {},
      removeTerminalFromCache: (terminalId) => {
        events.push(`cache:${terminalId}`);
      },
      onBulkCloseFailed: () => {},
      logLabel: "all tabs",
    });

    expect(events).toEqual(["cache:t1", "close:terminal_t1", "cache:t2", "close:terminal_t2"]);
  });

  it("reports a failed bulk close so removed terminals can be refetched", async () => {
    const onBulkCloseFailed = vi.fn();

    await closeBulkWorkspaceTabs({
      groups: classifyBulkClosableTabs([makeTerminalTab("t1")]),
      client: {
        closeItems: async () => {
          throw new Error("rpc failed");
        },
      } as never,
      closeTab: async (_tabId, action) => action(),
      closeWorkspaceTabWithCleanup: () => {},
      closeLayoutOnlyAgent: async () => {},
      removeTerminalFromCache: () => {},
      onBulkCloseFailed,
      logLabel: "all tabs",
    });

    await vi.waitFor(() => expect(onBulkCloseFailed).toHaveBeenCalledOnce());
  });

  it.each([
    {
      name: "agents, terminals and tabs",
      tabs: [makeAgentTab("a1"), makeTerminalTab("t1"), makeFileTab("/repo/a.ts")],
      message:
        "This will archive 1 agent(s), close 1 terminal(s), and close 1 tab(s). Any running process in a closed terminal will be stopped immediately.",
    },
    {
      name: "agents and terminals",
      tabs: [makeAgentTab("a1"), makeAgentTab("a2"), makeTerminalTab("t1")],
      message:
        "This will archive 2 agent(s) and close 1 terminal(s). Any running process in a closed terminal will be stopped immediately.",
    },
    {
      name: "terminals and tabs",
      tabs: [makeTerminalTab("t1"), makeFileTab("/repo/a.ts"), makeFileTab("/repo/b.ts")],
      message:
        "This will close 1 terminal(s) and close 2 tab(s). Any running process in a closed terminal will be stopped immediately.",
    },
    {
      name: "agents and tabs",
      tabs: [makeAgentTab("a1"), makeFileTab("/repo/a.ts")],
      message: "This will archive 1 agent(s) and close 1 tab(s).",
    },
    {
      name: "tabs only",
      tabs: [makeFileTab("/repo/a.ts")],
      message: "This will close 1 tab(s).",
    },
    {
      name: "agents only",
      tabs: [makeAgentTab("a1"), makeAgentTab("a2")],
      message: "This will archive 2 agent(s).",
    },
  ])("words the default confirmation for $name", ({ tabs, message }) => {
    expect(buildBulkCloseConfirmationMessage(classifyBulkClosableTabs(tabs))).toBe(message);
  });

  it("counts subagent tabs as plain tabs, since closing them archives nothing", () => {
    const groups = classifyBulkClosableTabs([makeAgentTab("root"), makeAgentTab("child")], (id) =>
      id === "child" ? "layout-only" : "archive",
    );

    expect(buildBulkCloseConfirmationMessage(groups)).toBe(
      "This will archive 1 agent(s) and close 1 tab(s).",
    );
  });

  it("leaves a subagent tab open when detaching it fails, and closes the rest", async () => {
    const warn = vi.fn();
    const cleanedTabs: string[] = [];
    const groups = classifyBulkClosableTabs(
      [makeAgentTab("child"), makeFileTab("/repo/a.ts")],
      () => "layout-only",
    );

    await closeBulkWorkspaceTabs({
      groups,
      client: { closeItems: vi.fn(async () => undefined) } as never,
      closeTab: async (_tabId, action) => action(),
      closeWorkspaceTabWithCleanup: ({ tabId }) => {
        cleanedTabs.push(tabId);
      },
      closeLayoutOnlyAgent: async () => {
        throw new Error("offline");
      },
      removeTerminalFromCache: () => {},
      onBulkCloseFailed: () => {},
      logLabel: "others",
      warn,
    });

    expect(cleanedTabs).toEqual(["file_/repo/a.ts"]);
    expect(warn).toHaveBeenCalledWith("[WorkspaceScreen] Failed to close subagent tab others", {
      error: expect.any(Error),
      agentId: "child",
    });
  });

  it("reports a destructive bulk close attempted without a host client", async () => {
    const onBulkCloseFailed = vi.fn();
    const warn = vi.fn();
    const cleanedTabs: string[] = [];

    await closeBulkWorkspaceTabs({
      groups: classifyBulkClosableTabs([makeAgentTab("a1")]),
      client: null,
      closeTab: async (_tabId, action) => action(),
      closeWorkspaceTabWithCleanup: ({ tabId }) => {
        cleanedTabs.push(tabId);
      },
      closeLayoutOnlyAgent: async () => {},
      removeTerminalFromCache: () => {},
      onBulkCloseFailed,
      logLabel: "to the left",
      warn,
    });

    expect(onBulkCloseFailed).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith("[WorkspaceScreen] Failed to bulk close tabs to the left", {
      error: expect.any(Error),
    });
    expect(cleanedTabs).toEqual(["agent_a1"]);
  });
});
