// @vitest-environment jsdom
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceRecovery } from "./use-workspace-recovery";

const h = vi.hoisted(() => ({
  client: {
    current: null as null | {
      inspectWorkspaceRecovery: ReturnType<typeof vi.fn>;
      restoreWorkspace: ReturnType<typeof vi.fn>;
    },
  },
  connected: { current: true },
  serverInfo: { current: null as null | { features?: { workspaceRecovery?: boolean } } },
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => h.client.current,
  useHostRuntimeIsConnected: () => h.connected.current,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (store: unknown) => unknown) =>
    selector({ sessions: { local: { serverInfo: h.serverInfo.current } } }),
}));

const recoverable = {
  kind: "recoverable",
  workspaceId: "ws-1",
  workspaceName: "Feature branch",
  action: "restore",
  branch: "feature",
};

let queryClient: QueryClient;

function mount(enabled = true) {
  return renderHook(
    (props: { enabled: boolean }) =>
      useWorkspaceRecovery({ serverId: "local", workspaceId: "ws-1", enabled: props.enabled }),
    {
      initialProps: { enabled },
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    },
  );
}

/** Mounts with real timers until the inspection settles, then takes over the clock. */
async function mountRecoverable() {
  const view = mount();
  await waitFor(() => expect(view.result.current.state.kind).toBe("recoverable"));
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  return view;
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms); // virtual time
  });
}

beforeEach(() => {
  queryClient = new QueryClient();
  h.client.current = {
    inspectWorkspaceRecovery: vi.fn(async () => recoverable),
    restoreWorkspace: vi.fn(async () => {}),
  };
  h.connected.current = true;
  h.serverInfo.current = { features: { workspaceRecovery: true } };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  queryClient.clear();
});

describe("useWorkspaceRecovery", () => {
  it("is idle while disabled, disconnected or without a client", () => {
    expect(mount(false).result.current.state).toEqual({ kind: "idle" });
    cleanup();

    h.connected.current = false;
    expect(mount().result.current.state).toEqual({ kind: "idle" });
    cleanup();

    h.connected.current = true;
    const inspect = h.client.current!.inspectWorkspaceRecovery;
    h.client.current = null;
    expect(mount().result.current.state).toEqual({ kind: "idle" });
    expect(inspect).not.toHaveBeenCalled();
  });

  it("keeps checking until the host has described itself", () => {
    h.serverInfo.current = null;
    const { result } = mount();
    expect(result.current.state).toEqual({ kind: "checking" });
    expect(h.client.current!.inspectWorkspaceRecovery).not.toHaveBeenCalled();
  });

  it("asks for a host upgrade when the host cannot recover workspaces", () => {
    h.serverInfo.current = { features: {} };
    const { result } = mount();
    expect(result.current.state).toEqual({ kind: "needsHostUpgrade" });
    expect(h.client.current!.inspectWorkspaceRecovery).not.toHaveBeenCalled();
  });

  it("inspects the workspace and offers the host's recovery", async () => {
    const { result } = mount();
    expect(result.current.state).toEqual({ kind: "checking" });

    await waitFor(() =>
      expect(result.current.state).toEqual({
        kind: "recoverable",
        recovery: recoverable,
        phase: "ready",
        error: null,
      }),
    );
    expect(h.client.current!.inspectWorkspaceRecovery).toHaveBeenCalledExactlyOnceWith("ws-1");
  });

  it("reports a workspace the host cannot recover", async () => {
    const unavailable = { kind: "unavailable", workspaceId: "ws-1", reason: "deleted" };
    h.client.current!.inspectWorkspaceRecovery.mockResolvedValue(unavailable);
    const { result } = mount();

    await waitFor(() =>
      expect(result.current.state).toEqual({ kind: "unavailable", recovery: unavailable }),
    );
  });

  it("surfaces a failed inspection and retries it on request", async () => {
    h.client.current!.inspectWorkspaceRecovery.mockRejectedValueOnce(new Error("host timed out"));
    const { result } = mount();
    await waitFor(() =>
      expect(result.current.state).toEqual({ kind: "inspectionFailed", error: "host timed out" }),
    );

    act(() => result.current.retryInspection());
    await waitFor(() => expect(result.current.state.kind).toBe("recoverable"));
    expect(h.client.current!.inspectWorkspaceRecovery).toHaveBeenCalledTimes(2);
  });

  it("shows the restoring state for a minimum time before asking the host to restore", async () => {
    const { result } = await mountRecoverable();

    act(() => result.current.restore());
    await advance(0);
    expect(result.current.state).toMatchObject({ kind: "recoverable", phase: "restoring" });

    await advance(300);
    expect(h.client.current!.restoreWorkspace).not.toHaveBeenCalled();
    expect(result.current.state).toMatchObject({ phase: "restoring", error: null });

    await advance(200);
    expect(h.client.current!.restoreWorkspace).toHaveBeenCalledExactlyOnceWith("ws-1");
    expect(result.current.state).toMatchObject({ kind: "recoverable", phase: "ready" });
  });

  it("keeps the recovery on offer with the error when restoring fails", async () => {
    h.client.current!.restoreWorkspace.mockRejectedValueOnce(new Error("branch is gone"));
    const { result } = await mountRecoverable();

    act(() => result.current.restore());
    await advance(1_000);

    expect(result.current.state).toEqual({
      kind: "recoverable",
      recovery: recoverable,
      phase: "failed",
      error: "branch is gone",
    });
  });

  it("refuses to restore once the host has disconnected", async () => {
    const view = await mountRecoverable();
    h.connected.current = false;
    view.rerender({ enabled: true });
    expect(view.result.current.state).toEqual({ kind: "idle" });

    act(() => view.result.current.restore());
    await advance(1_000);
    expect(h.client.current!.restoreWorkspace).not.toHaveBeenCalled();

    // Reconnected, the failed attempt is still explained next to the offer.
    h.connected.current = true;
    view.rerender({ enabled: true });
    expect(view.result.current.state).toMatchObject({
      kind: "recoverable",
      phase: "failed",
      error: "The host disconnected before the workspace could be recovered.",
    });
  });
});
