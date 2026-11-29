/**
 * @vitest-environment jsdom
 */
import { i18n } from "@/i18n/i18next";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { useWorkspaceTerminals } from "./use-workspace-terminals";

const SERVER_ID = "server-1";
const WORKSPACE_ID = "ws-1";
const CWD = "/repo/app";

type HookInput = Parameters<typeof useWorkspaceTerminals>[0];

function makeClient(terminalIds: string[] = ["term-1"]) {
  let listed = terminalIds;
  return {
    setListed(next: string[]) {
      listed = next;
    },
    listTerminals: vi.fn(async () => ({
      cwd: CWD,
      terminals: listed.map((id) => ({ id, name: id })),
      requestId: "list-1",
    })),
    createTerminal: vi.fn(async () => ({
      terminal: { id: "term-new", name: "zsh", cwd: CWD },
      error: null,
      requestId: "create-1",
    })),
    killTerminal: vi.fn(async (terminalId: string) => ({
      terminalId,
      success: true,
      requestId: "kill-1",
    })),
  };
}

function setup(overrides: Partial<HookInput> = {}, client = makeClient()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const callbacks = {
    onTerminalCreated: vi.fn(),
    onScriptTerminalSelected: vi.fn(),
    onWorkspacePathUnavailable: vi.fn(),
    onTerminalCreateQueued: vi.fn(),
    onTerminalCreateFailed: vi.fn(),
  };
  const initialProps: HookInput = {
    client: client as unknown as DaemonClient,
    isConnected: true,
    isRouteFocused: true,
    normalizedServerId: SERVER_ID,
    normalizedWorkspaceId: WORKSPACE_ID,
    workspaceDirectory: CWD,
    workspaceScripts: [],
    hasHydratedWorkspaces: true,
    isMissingWorkspaceDirectory: false,
    ...callbacks,
    ...overrides,
  };
  const hook = renderHook((input: HookInput) => useWorkspaceTerminals(input), {
    initialProps,
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
  return {
    ...hook,
    client,
    callbacks,
    queryClient,
    update: (next: Partial<HookInput>) => hook.rerender({ ...initialProps, ...next }),
  };
}

async function waitForTerminals(
  hook: { result: { current: ReturnType<typeof useWorkspaceTerminals> } },
  expected: string[],
): Promise<void> {
  await waitFor(() => {
    expect(hook.result.current.liveTerminalIds).toEqual(expected);
  });
}

function script(terminalId: string | null): WorkspaceDescriptor["scripts"][number] {
  return {
    scriptName: "dev",
    type: "script",
    hostname: "dev",
    port: null,
    lifecycle: "running",
    health: null,
    exitCode: null,
    terminalId,
  } as WorkspaceDescriptor["scripts"][number];
}

afterEach(() => {
  cleanup();
});

describe("useWorkspaceTerminals", () => {
  it("lists the workspace's terminals and separates script terminals from standalone ones", async () => {
    const client = makeClient(["term-1", "term-script"]);
    const hook = setup({ workspaceScripts: [script("term-script"), script(null)] }, client);

    await waitForTerminals(hook, ["term-1", "term-script"]);

    expect(client.listTerminals).toHaveBeenCalledWith(CWD, undefined, {
      workspaceId: WORKSPACE_ID,
    });
    expect(hook.result.current.canCreateNow).toBe(true);
    expect(hook.result.current.knownTerminalIds).toEqual(["term-1", "term-script"]);
    expect(hook.result.current.standaloneTerminalIds).toEqual(["term-1"]);
    expect(hook.result.current.queryKey).toEqual(["terminals", SERVER_ID, CWD, WORKSPACE_ID]);
  });

  it("lists by directory alone when the workspace has no id", async () => {
    const hook = setup({ normalizedWorkspaceId: "" });

    await waitForTerminals(hook, ["term-1"]);

    expect(hook.client.listTerminals).toHaveBeenCalledWith(CWD, undefined, {});
    expect(hook.result.current.queryKey).toEqual(["terminals", SERVER_ID, CWD, null]);
  });

  it("does not list terminals for a background route", () => {
    const hook = setup({ isRouteFocused: false });

    expect(hook.result.current.canCreateNow).toBe(false);
    expect(hook.client.listTerminals).not.toHaveBeenCalled();
    expect(hook.result.current.liveTerminalIds).toEqual([]);
  });

  it("creates a terminal, adds it to the list at once and reports where it should open", async () => {
    const hook = setup();
    await waitForTerminals(hook, ["term-1"]);
    hook.client.setListed(["term-1", "term-new"]);
    const destination = { kind: "open" as const, paneId: "pane-1" };

    act(() => {
      hook.result.current.createTerminal({ destination });
    });

    await waitFor(() => {
      expect(hook.callbacks.onTerminalCreated).toHaveBeenCalledWith({
        terminalId: "term-new",
        destination,
      });
    });
    expect(hook.client.createTerminal).toHaveBeenCalledWith(CWD, undefined, undefined, {
      workspaceId: WORKSPACE_ID,
    });
    await waitForTerminals(hook, ["term-1", "term-new"]);
    expect(hook.callbacks.onTerminalCreateFailed).not.toHaveBeenCalled();
  });

  it("launches a terminal profile with its command and arguments", async () => {
    const hook = setup({ normalizedWorkspaceId: "" });
    await waitForTerminals(hook, ["term-1"]);

    act(() => {
      hook.result.current.createTerminal({
        destination: { kind: "replace", tabId: "tab-1" },
        profile: { id: "fish", name: "Fish", command: "fish", args: ["-l"] },
      });
    });

    await waitFor(() => {
      expect(hook.callbacks.onTerminalCreated).toHaveBeenCalledWith({
        terminalId: "term-new",
        destination: { kind: "replace", tabId: "tab-1" },
      });
    });
    expect(hook.client.createTerminal).toHaveBeenCalledWith(CWD, "Fish", undefined, {
      command: "fish",
      args: ["-l"],
      workspaceId: undefined,
    });
  });

  it("reports the daemon's reason when a terminal fails to spawn", async () => {
    const hook = setup();
    await waitForTerminals(hook, ["term-1"]);
    hook.client.createTerminal.mockResolvedValue({
      terminal: null,
      error: "fish: command not found",
      requestId: "create-2",
    } as never);

    act(() => {
      hook.result.current.createTerminal({ destination: { kind: "open" } });
    });

    await waitFor(() => {
      expect(hook.callbacks.onTerminalCreateFailed).toHaveBeenCalledWith("fish: command not found");
    });
    expect(hook.callbacks.onTerminalCreated).not.toHaveBeenCalled();
  });

  it("treats a create that returns no terminal and no error as nothing to open", async () => {
    const hook = setup();
    await waitForTerminals(hook, ["term-1"]);
    hook.client.createTerminal.mockResolvedValue({
      terminal: null,
      error: null,
      requestId: "create-3",
    } as never);

    act(() => {
      hook.result.current.createTerminal({ destination: { kind: "open" } });
    });

    await waitFor(() => {
      expect(hook.client.listTerminals.mock.calls.length).toBeGreaterThan(1);
    });
    expect(hook.callbacks.onTerminalCreated).not.toHaveBeenCalled();
    expect(hook.callbacks.onTerminalCreateFailed).not.toHaveBeenCalled();
  });

  it("refuses to create a terminal for a workspace whose directory is gone", () => {
    const hook = setup({ workspaceDirectory: null, isMissingWorkspaceDirectory: true });

    act(() => {
      hook.result.current.createTerminal({ destination: { kind: "open" } });
    });

    expect(hook.callbacks.onWorkspacePathUnavailable).toHaveBeenCalledOnce();
    expect(hook.callbacks.onTerminalCreateQueued).not.toHaveBeenCalled();
    expect(hook.result.current.pendingCreateInput).toBeNull();
  });

  it("queues a create while the host is away and runs it once it is back", async () => {
    const hook = setup({ isConnected: false });
    const destination = { kind: "open" as const };

    act(() => {
      hook.result.current.createTerminal({ destination });
    });
    expect(hook.callbacks.onTerminalCreateQueued).toHaveBeenCalledOnce();
    expect(hook.result.current.pendingCreateInput).toEqual({ destination });

    // A second request while one is queued is dropped rather than queued twice.
    act(() => {
      hook.result.current.createTerminal({ destination: { kind: "open", paneId: "other" } });
    });
    expect(hook.callbacks.onTerminalCreateQueued).toHaveBeenCalledOnce();
    expect(hook.client.createTerminal).not.toHaveBeenCalled();

    hook.update({ isConnected: true });

    await waitFor(() => {
      expect(hook.callbacks.onTerminalCreated).toHaveBeenCalledWith({
        terminalId: "term-new",
        destination,
      });
    });
    expect(hook.client.createTerminal).toHaveBeenCalledOnce();
    expect(hook.result.current.pendingCreateInput).toBeNull();
  });

  it("drops a queued create when the workspace turns out to have no directory", () => {
    const hook = setup({
      workspaceDirectory: null,
      hasHydratedWorkspaces: false,
      isMissingWorkspaceDirectory: false,
    });
    act(() => {
      hook.result.current.createTerminal({ destination: { kind: "open" } });
    });
    expect(hook.result.current.pendingCreateInput).not.toBeNull();

    hook.update({
      workspaceDirectory: null,
      hasHydratedWorkspaces: true,
      isMissingWorkspaceDirectory: true,
    });

    expect(hook.callbacks.onWorkspacePathUnavailable).toHaveBeenCalledOnce();
    expect(hook.result.current.pendingCreateInput).toBeNull();
    expect(hook.client.createTerminal).not.toHaveBeenCalled();
  });

  it("fails a create that is forced without a host client", async () => {
    const hook = setup({ client: null });

    await act(async () => {
      await hook.result.current.createMutation
        .mutateAsync({ destination: { kind: "open" } })
        .catch(() => undefined);
    });

    expect(hook.callbacks.onTerminalCreateFailed).toHaveBeenCalledWith(
      i18n.t("workspace.terminal.hostDisconnected"),
    );
  });

  it("knows a just-started script terminal before the list reports it", async () => {
    const hook = setup();
    await waitForTerminals(hook, ["term-1"]);
    hook.client.setListed(["term-1", "term-script"]);

    act(() => {
      hook.result.current.handleScriptTerminalStarted("term-script");
    });

    expect(hook.callbacks.onScriptTerminalSelected).toHaveBeenCalledWith("term-script");
    expect(hook.result.current.knownTerminalIds).toEqual(["term-1", "term-script"]);
    // It belongs to a script, so it never counts as a standalone terminal tab.
    await waitForTerminals(hook, ["term-1", "term-script"]);
    expect(hook.result.current.knownTerminalIds).toEqual(["term-1", "term-script"]);
  });

  it("forgets a started script terminal that a newer list no longer contains", async () => {
    const hook = setup();
    await waitForTerminals(hook, ["term-1"]);
    const listsBefore = hook.client.listTerminals.mock.calls.length;

    act(() => {
      hook.result.current.handleScriptTerminalStarted("term-gone");
    });
    expect(hook.result.current.knownTerminalIds).toContain("term-gone");

    await waitFor(() => {
      expect(hook.client.listTerminals.mock.calls.length).toBeGreaterThan(listsBefore);
      expect(hook.result.current.knownTerminalIds).toEqual(["term-1"]);
    });
  });

  it("forgets started script terminals when the workspace changes", async () => {
    const hook = setup({ isRouteFocused: false });
    act(() => {
      hook.result.current.handleScriptTerminalStarted("term-script");
    });
    expect(hook.result.current.knownTerminalIds).toEqual(["term-script"]);

    hook.update({ isRouteFocused: false, normalizedWorkspaceId: "ws-2" });

    await waitFor(() => {
      expect(hook.result.current.knownTerminalIds).toEqual([]);
    });
  });

  it("selects a script terminal for viewing without touching the list", async () => {
    const hook = setup();
    await waitForTerminals(hook, ["term-1"]);
    const listsBefore = hook.client.listTerminals.mock.calls.length;

    act(() => {
      hook.result.current.handleViewScriptTerminal("term-1");
    });

    expect(hook.callbacks.onScriptTerminalSelected).toHaveBeenCalledWith("term-1");
    expect(hook.client.listTerminals.mock.calls.length).toBe(listsBefore);
  });

  it("removes a terminal from the cached list and refetches on demand", async () => {
    const hook = setup({}, makeClient(["term-1", "term-2"]));
    await waitForTerminals(hook, ["term-1", "term-2"]);

    act(() => {
      hook.result.current.removeTerminalFromCache("term-1");
    });
    await waitForTerminals(hook, ["term-2"]);
    expect(hook.result.current.terminals).toEqual([{ id: "term-2", name: "term-2" }]);

    act(() => {
      hook.result.current.invalidateTerminals();
    });
    await waitForTerminals(hook, ["term-1", "term-2"]);
  });

  it("kills a terminal and rejects when the host refuses or is gone", async () => {
    const hook = setup();

    await expect(hook.result.current.killMutation.mutateAsync("term-1")).resolves.toMatchObject({
      success: true,
    });
    expect(hook.client.killTerminal).toHaveBeenCalledWith("term-1");

    hook.client.killTerminal.mockResolvedValue({
      terminalId: "term-1",
      success: false,
      requestId: "kill-2",
    });
    await expect(hook.result.current.killMutation.mutateAsync("term-1")).rejects.toThrow(
      "Unable to close terminal",
    );

    hook.update({ client: null });
    await expect(hook.result.current.killMutation.mutateAsync("term-1")).rejects.toThrow(
      i18n.t("workspace.terminal.hostDisconnected"),
    );
  });
});
