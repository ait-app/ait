// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMonitorSelection } from "./queries";

const h = vi.hoisted(() => ({
  hosts: { current: [] as { serverId: string; label: string }[] },
  active: { current: null as { serverId: string } | null },
  last: { current: null as { serverId: string } | null },
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => h.hosts.current,
  useHostRuntimeIsConnected: () => true,
  getHostRuntimeStore: () => ({ getClient: () => null }),
}));
vi.mock("@/stores/session-store", () => ({ useSessionStore: () => undefined }));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => true }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => h.active.current,
  useLastWorkspaceSelection: () => h.last.current,
}));

const desktop = { serverId: "a", label: "Desktop" };
const laptop = { serverId: "b", label: "Laptop" };

beforeEach(() => {
  h.hosts.current = [desktop, laptop];
  h.active.current = null;
  h.last.current = null;
});

afterEach(cleanup);

describe("useMonitorSelection", () => {
  it("follows the active workspace's host, then the last one, then the first host", () => {
    h.active.current = { serverId: "b" };
    h.last.current = { serverId: "a" };
    const view = renderHook(() => useMonitorSelection());
    expect(view.result.current).toMatchObject({
      host: laptop,
      picked: null,
      hosts: [desktop, laptop],
    });

    h.active.current = null;
    view.rerender();
    expect(view.result.current.host).toEqual(desktop);

    h.last.current = { serverId: "b" };
    view.rerender();
    expect(view.result.current.host).toEqual(laptop);

    h.last.current = null;
    view.rerender();
    expect(view.result.current.host).toEqual(desktop);
  });

  it("keeps a pinned host over the active workspace until unpinned", () => {
    h.active.current = { serverId: "a" };
    const { result } = renderHook(() => useMonitorSelection());

    act(() => result.current.select("b"));
    expect(result.current).toMatchObject({ host: laptop, picked: "b" });

    act(() => result.current.select(null));
    expect(result.current).toMatchObject({ host: desktop, picked: null });
  });

  it("forgets a pin whose host was removed", () => {
    h.active.current = { serverId: "a" };
    const view = renderHook(() => useMonitorSelection());
    act(() => view.result.current.select("b"));

    h.hosts.current = [desktop];
    view.rerender();
    expect(view.result.current).toMatchObject({ host: desktop, picked: null });
  });

  it("has nothing to monitor without hosts", () => {
    h.hosts.current = [];
    const { result } = renderHook(() => useMonitorSelection());
    expect(result.current.host).toBeNull();
  });
});
