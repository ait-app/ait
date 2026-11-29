/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ navigateToAgent: vi.fn() }));
vi.mock("@/navigation/navigate-to-agent", () => ({ navigateToAgent: mocks.navigateToAgent }));

import { AgentNavigationListener } from "./agent-navigation";

type Listener = (payload: unknown) => void;

interface HostFake {
  listeners: Listener[];
  unlisten: ReturnType<typeof vi.fn<() => void>>;
  on: ReturnType<typeof vi.fn<(event: string, handler: Listener) => Promise<() => void>>>;
  ready: ReturnType<typeof vi.fn<() => Promise<{ serverId: string; agentId: string } | null>>>;
}

function installHost(): HostFake {
  const fake: HostFake = {
    listeners: [],
    unlisten: vi.fn<() => void>(),
    on: vi.fn(async (_event: string, handler: Listener) => {
      fake.listeners.push(handler);
      return fake.unlisten;
    }),
    ready: vi.fn(async () => null),
  };
  window.paseoDesktop = { events: { on: fake.on }, agentNavigation: { ready: fake.ready } };
  return fake;
}

async function renderListener() {
  const view = render(<AgentNavigationListener />);
  await act(async () => {});
  return view;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  mocks.navigateToAgent.mockReset();
});

afterEach(() => {
  cleanup();
  delete window.paseoDesktop;
  vi.useRealTimers();
});

describe("AgentNavigationListener", () => {
  it("opens the agent the desktop app was launched for", async () => {
    const host = installHost();
    host.ready.mockResolvedValue({ serverId: " srv-1 ", agentId: " agent-9 " });

    await renderListener();

    expect(host.on).toHaveBeenCalledWith("open-agent", expect.any(Function));
    expect(mocks.navigateToAgent).toHaveBeenCalledTimes(1);
    expect(mocks.navigateToAgent).toHaveBeenCalledWith({ serverId: "srv-1", agentId: "agent-9" });
  });

  it("navigates on later open-agent events and ignores incomplete ones", async () => {
    const host = installHost();
    await renderListener();
    const emit = (payload: unknown) => act(() => host.listeners[0]?.(payload));

    emit({ payload: { serverId: "srv-1", agentId: "agent-1" } });
    emit({ serverId: "srv-2", agentId: "agent-2" });
    emit({ serverId: "srv-3", agentId: "   " });
    emit({ serverId: 7, agentId: "agent-4" });
    emit(null);

    expect(mocks.navigateToAgent.mock.calls).toEqual([
      [{ serverId: "srv-1", agentId: "agent-1" }],
      [{ serverId: "srv-2", agentId: "agent-2" }],
    ]);
  });

  it("does not subscribe when the desktop app lacks agent navigation", async () => {
    await renderListener();
    cleanup();

    const on = vi.fn(async () => () => undefined);
    window.paseoDesktop = { events: { on } };
    await renderListener();

    expect(on).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("re-subscribes a second later when the main process is not ready", async () => {
    const host = installHost();
    host.ready
      .mockRejectedValueOnce(new Error("main process still starting"))
      .mockResolvedValueOnce({ serverId: "srv-1", agentId: "agent-1" });

    await renderListener();
    expect(host.unlisten).toHaveBeenCalledTimes(1);
    expect(mocks.navigateToAgent).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(999); // virtual time
    });
    expect(host.on).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1); // virtual time
    });

    expect(host.on).toHaveBeenCalledTimes(2);
    expect(mocks.navigateToAgent).toHaveBeenCalledWith({ serverId: "srv-1", agentId: "agent-1" });
  });

  it("stops listening and retrying once unmounted", async () => {
    const host = installHost();
    const view = await renderListener();

    view.unmount();
    expect(host.unlisten).toHaveBeenCalledTimes(1);

    const failing = installHost();
    failing.on.mockRejectedValue(new Error("events unavailable"));
    const retrying = await renderListener();
    expect(vi.getTimerCount()).toBe(1);
    retrying.unmount();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("releases a subscription that resolves after unmount without navigating", async () => {
    const host = installHost();
    let resolveListen!: (unlisten: () => void) => void;
    host.on.mockReturnValue(
      new Promise<() => void>((resolve) => {
        resolveListen = resolve;
      }),
    );
    host.ready.mockResolvedValue({ serverId: "srv-1", agentId: "agent-1" });
    const view = await renderListener();

    view.unmount();
    await act(async () => resolveListen(host.unlisten));

    expect(host.unlisten).toHaveBeenCalledTimes(1);
    expect(host.ready).not.toHaveBeenCalled();
    expect(mocks.navigateToAgent).not.toHaveBeenCalled();
  });
});
