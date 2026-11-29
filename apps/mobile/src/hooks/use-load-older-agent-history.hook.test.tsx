/** @vitest-environment jsdom */
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToastApi } from "@/components/toast-host";
import { useSessionStore } from "@/stores/session-store";
import { useLoadOlderAgentHistory } from "./use-load-older-agent-history";

const runtime = vi.hoisted(() => ({ fetchAgentTimeline: vi.fn() }));

vi.mock("@/runtime/host-runtime", () => ({ getHostRuntimeStore: () => runtime }));
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const SERVER_ID = "server-a";
const AGENT_ID = "agent-1";

const toast = { show: vi.fn(), copied: vi.fn(), error: vi.fn() } satisfies ToastApi;

/** Puts the agent's timeline in the synced state with (or without) older history available. */
function seedTimeline(input: { hasOlder: boolean; startSeq?: number }): void {
  const store = useSessionStore.getState();
  store.setAgentAuthoritativeHistoryApplied(SERVER_ID, AGENT_ID, true);
  store.setAgentTimelineCursor(
    SERVER_ID,
    new Map([[AGENT_ID, { epoch: "epoch-1", startSeq: input.startSeq ?? 41, endSeq: 80 }]]),
  );
  useSessionStore.setState((state) => {
    const session = state.sessions[SERVER_ID];
    if (!session) return state;
    return {
      sessions: {
        ...state.sessions,
        [SERVER_ID]: {
          ...session,
          agentTimelineHasOlder: new Map([[AGENT_ID, input.hasOlder]]),
        },
      },
    };
  });
}

function mount() {
  return renderHook(() =>
    useLoadOlderAgentHistory({ serverId: SERVER_ID, agentId: AGENT_ID, toast }),
  );
}

beforeEach(() => {
  runtime.fetchAgentTimeline.mockReset();
  runtime.fetchAgentTimeline.mockResolvedValue(undefined);
  for (const mock of Object.values(toast)) mock.mockReset();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  useSessionStore.getState().initializeSession(SERVER_ID, {} as DaemonClient);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

describe("useLoadOlderAgentHistory", () => {
  it("reports nothing to load before the timeline has synced", async () => {
    const view = mount();

    expect(view.result.current).toMatchObject({
      hasOlder: false,
      isLoadingOlder: false,
      progressKey: null,
    });
    await expect(view.result.current.loadOlder()).resolves.toBe(false);
    expect(runtime.fetchAgentTimeline).not.toHaveBeenCalled();
  });

  it("fetches the page before the oldest loaded row and shows progress meanwhile", async () => {
    seedTimeline({ hasOlder: true });
    const fetched = Promise.withResolvers<void>();
    runtime.fetchAgentTimeline.mockReturnValue(fetched.promise);
    const view = mount();
    expect(view.result.current).toMatchObject({
      hasOlder: true,
      isLoadingOlder: false,
      progressKey: "epoch-1:41",
    });

    let pending = Promise.resolve(false);
    act(() => {
      pending = view.result.current.loadOlder();
    });
    await waitFor(() => expect(view.result.current.isLoadingOlder).toBe(true));
    expect(runtime.fetchAgentTimeline).toHaveBeenCalledExactlyOnceWith(SERVER_ID, AGENT_ID, {
      direction: "before",
      cursor: { epoch: "epoch-1", seq: 41 },
      limit: 40,
      projection: "projected",
    });

    // A second request while one is running is absorbed rather than doubled.
    await expect(view.result.current.loadOlder()).resolves.toBe(true);
    expect(runtime.fetchAgentTimeline).toHaveBeenCalledOnce();

    fetched.resolve();
    await act(async () => {
      await expect(pending).resolves.toBe(true);
    });
    await waitFor(() => expect(view.result.current.isLoadingOlder).toBe(false));
    expect(toast.show).not.toHaveBeenCalled();
  });

  it("moves its progress key as older rows arrive", () => {
    seedTimeline({ hasOlder: true });
    const view = mount();

    act(() => seedTimeline({ hasOlder: false, startSeq: 1 }));

    expect(view.result.current.progressKey).toBe("epoch-1:1");
    expect(view.result.current.hasOlder).toBe(false);
  });

  it("does not fetch once the start of the history is loaded", async () => {
    seedTimeline({ hasOlder: false });
    const view = mount();

    await expect(view.result.current.loadOlder()).resolves.toBe(false);
    expect(runtime.fetchAgentTimeline).not.toHaveBeenCalled();
  });

  it("does not fetch while the host is disconnected", async () => {
    seedTimeline({ hasOlder: true });
    useSessionStore.getState().updateSessionClient(SERVER_ID, null as unknown as DaemonClient);
    const view = mount();

    await expect(view.result.current.loadOlder()).resolves.toBe(false);
    expect(runtime.fetchAgentTimeline).not.toHaveBeenCalled();
  });

  it("tells the user when older history could not be loaded and clears the spinner", async () => {
    seedTimeline({ hasOlder: true });
    const failure = new Error("timeout");
    runtime.fetchAgentTimeline.mockRejectedValue(failure);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const view = mount();

    await act(async () => {
      await expect(view.result.current.loadOlder()).resolves.toBe(true);
    });

    expect(toast.show).toHaveBeenCalledExactlyOnceWith("loadOlderHistory.failed", {
      durationMs: 2200,
      testID: "agent-load-older-history-toast",
    });
    expect(warn).toHaveBeenCalledWith(
      "[Timeline] failed to load older agent history",
      AGENT_ID,
      failure,
    );
    expect(view.result.current.isLoadingOlder).toBe(false);
  });
});
