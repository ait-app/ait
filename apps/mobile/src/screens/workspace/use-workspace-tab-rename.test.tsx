/**
 * @vitest-environment jsdom
 */
import { i18n } from "@/i18n/i18next";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { useWorkspaceTabRename, WorkspaceTabRenameModal } from "./use-workspace-tab-rename";

const h = vi.hoisted(() => ({ modal: null as Record<string, unknown> | null }));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

vi.mock("@/components/rename-modal", () => ({
  AdaptiveRenameModal: (props: Record<string, unknown>) => {
    h.modal = props;
    return null;
  },
}));

const SERVER_ID = "server-1";
const TERMINALS_KEY = ["terminals", SERVER_ID, "/repo/app", "ws-1"] as const;

const terminalTab: WorkspaceTabDescriptor = {
  key: "tab-terminal",
  tabId: "tab-terminal",
  kind: "terminal",
  target: { kind: "terminal", terminalId: "term-1" },
};
const agentTab: WorkspaceTabDescriptor = {
  key: "tab-agent",
  tabId: "tab-agent",
  kind: "agent",
  target: { kind: "agent", agentId: "agent-1" },
};

function makeClient() {
  return {
    renameTerminal: vi.fn(async (_input: { terminalId: string; title: string }) => ({
      success: true,
      error: null as string | null,
    })),
    updateAgent: vi.fn(async (_agentId: string, _update: { name: string }) => undefined),
  };
}

type Terminals = Parameters<typeof useWorkspaceTabRename>[0]["terminalsData"];

function setup(
  options: { client?: ReturnType<typeof makeClient> | null; terminals?: unknown[] } = {},
) {
  const client = options.client === undefined ? makeClient() : options.client;
  const queryClient = new QueryClient();
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const hook = renderHook(() =>
    useWorkspaceTabRename({
      client: client as unknown as DaemonClient | null,
      normalizedServerId: SERVER_ID,
      queryClient,
      terminalsData: { terminals: options.terminals ?? [] } as unknown as Terminals,
      terminalsQueryKey: TERMINALS_KEY,
    }),
  );
  return { client, hook, invalidate };
}

function seedAgent(title: string | null): void {
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, null);
  store.setAgents(SERVER_ID, new Map([["agent-1", { id: "agent-1", title } as Agent]]));
}

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER_ID);
  h.modal = null;
  vi.restoreAllMocks();
});

describe("useWorkspaceTabRename", () => {
  it("starts renaming a terminal from its title, falling back to its name", () => {
    const { hook } = setup({
      terminals: [
        { id: "term-1", name: "zsh", title: "dev server" },
        { id: "term-2", name: "fish" },
      ],
    });
    expect(hook.result.current.renamingTab).toBeNull();

    act(() => {
      hook.result.current.handleRenameTab(terminalTab);
    });
    expect(hook.result.current.renamingTab).toEqual({
      kind: "terminal",
      id: "term-1",
      currentTitle: "dev server",
    });

    act(() => {
      hook.result.current.handleRenameTab({
        ...terminalTab,
        target: { kind: "terminal", terminalId: "term-2" },
      });
    });
    expect(hook.result.current.renamingTab?.currentTitle).toBe("fish");

    act(() => {
      hook.result.current.handleRenameTab({
        ...terminalTab,
        target: { kind: "terminal", terminalId: "term-unlisted" },
      });
    });
    expect(hook.result.current.renamingTab).toEqual({
      kind: "terminal",
      id: "term-unlisted",
      currentTitle: "",
    });
  });

  it("starts renaming an agent from its current title", () => {
    seedAgent("Fix login");
    const { hook } = setup();

    act(() => {
      hook.result.current.handleRenameTab(agentTab);
    });

    expect(hook.result.current.renamingTab).toEqual({
      kind: "agent",
      id: "agent-1",
      currentTitle: "Fix login",
    });
  });

  it("starts an agent without a title, or one the session does not know, from empty", () => {
    const { hook } = setup();

    act(() => {
      hook.result.current.handleRenameTab(agentTab);
    });

    expect(hook.result.current.renamingTab?.currentTitle).toBe("");
  });

  it("does not offer renaming for other kinds of tab", () => {
    const { hook } = setup();

    act(() => {
      hook.result.current.handleRenameTab({
        key: "tab-file",
        tabId: "tab-file",
        kind: "file",
        target: { kind: "file", path: "/repo/app/main.ts" },
      });
    });

    expect(hook.result.current.renamingTab).toBeNull();
  });

  it("renames a terminal with the trimmed title and refreshes the terminal list", async () => {
    const { client, hook, invalidate } = setup({ terminals: [{ id: "term-1", name: "zsh" }] });
    act(() => {
      hook.result.current.handleRenameTab(terminalTab);
    });

    await act(async () => {
      await hook.result.current.handleRenameModalSubmit("  api server  ");
    });

    expect(client?.renameTerminal).toHaveBeenCalledWith({
      terminalId: "term-1",
      title: "api server",
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: TERMINALS_KEY });
    expect(client?.updateAgent).not.toHaveBeenCalled();
  });

  it("surfaces the host's reason when a terminal rename is refused", async () => {
    const client = makeClient();
    const { hook, invalidate } = setup({ client });
    act(() => {
      hook.result.current.handleRenameTab(terminalTab);
    });

    client.renameTerminal.mockResolvedValueOnce({ success: false, error: "terminal exited" });
    await expect(hook.result.current.handleRenameModalSubmit("x")).rejects.toThrow(
      "terminal exited",
    );
    client.renameTerminal.mockResolvedValueOnce({ success: false, error: null });
    await expect(hook.result.current.handleRenameModalSubmit("x")).rejects.toThrow(
      "Failed to rename terminal",
    );
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("renames an agent and refreshes the agent lists that show its name", async () => {
    seedAgent("Fix login");
    const { client, hook, invalidate } = setup();
    act(() => {
      hook.result.current.handleRenameTab(agentTab);
    });

    await act(async () => {
      await hook.result.current.handleRenameModalSubmit(" Fix logout ");
    });

    expect(client?.updateAgent).toHaveBeenCalledWith("agent-1", { name: "Fix logout" });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["sidebarAgentsList", SERVER_ID] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["allAgents", SERVER_ID] });
  });

  it("refuses to rename while the host is disconnected", async () => {
    const { hook } = setup({ client: null });
    act(() => {
      hook.result.current.handleRenameTab(terminalTab);
    });

    await expect(hook.result.current.handleRenameModalSubmit("x")).rejects.toThrow(
      i18n.t("workspace.terminal.hostDisconnected"),
    );
  });

  it("does nothing when submitted with no rename in progress, and forgets a closed rename", async () => {
    const { client, hook } = setup();

    await act(async () => {
      await hook.result.current.handleRenameModalSubmit("x");
    });
    expect(client?.renameTerminal).not.toHaveBeenCalled();

    act(() => {
      hook.result.current.handleRenameTab(terminalTab);
    });
    act(() => {
      hook.result.current.handleRenameModalClose();
    });
    expect(hook.result.current.renamingTab).toBeNull();
  });
});

describe("WorkspaceTabRenameModal", () => {
  it("stays hidden while nothing is being renamed", () => {
    render(<WorkspaceTabRenameModal renamingTab={null} onClose={vi.fn()} onSubmit={vi.fn()} />);

    expect(h.modal).toMatchObject({ visible: false, initialValue: "", testID: undefined });
  });

  it.each([
    { kind: "terminal" as const, title: "workspace.tabs.menu.renameTerminal" },
    { kind: "agent" as const, title: "workspace.tabs.menu.renameAgent" },
  ])("asks for a new $kind name starting from the current one", ({ kind, title }) => {
    const onClose = vi.fn();
    const onSubmit = vi.fn();
    render(
      <WorkspaceTabRenameModal
        renamingTab={{ kind, id: "id-1", currentTitle: "Current" }}
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

    expect(h.modal).toEqual({
      visible: true,
      title: i18n.t(title),
      initialValue: "Current",
      submitLabel: i18n.t("workspace.tabs.menu.rename"),
      maxLength: 200,
      onClose,
      onSubmit,
      testID: `workspace-tab-rename-modal-${kind}-id-1`,
    });
  });
});
