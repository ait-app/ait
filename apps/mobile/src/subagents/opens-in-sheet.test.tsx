/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSubagentOpensInSheet } from "./opens-in-sheet";
import type { SubagentRow } from "./select";

const fixture = vi.hoisted(() => ({
  opensInSheet: null as unknown as ReturnType<typeof import("vitest").vi.fn>,
}));

// A layout store with just the state the hook reads: the answer comes from `opensInSheet`,
// and the layout mode and the workspace's tabs are what can change that answer.
vi.mock("@/stores/workspace-layout-store", async () => {
  const { create } = await import("zustand");
  const { vi: vitest } = await import("vitest");
  interface FakeLayoutState {
    layoutMode: "compact" | "wide";
    layoutByWorkspace: Record<string, { tabs: string[] }>;
    opensInSheet: (input: { workspaceKey: string; target: { kind: string } }) => boolean;
  }
  const useWorkspaceLayoutStore = create<FakeLayoutState>(() => ({
    layoutMode: "wide",
    layoutByWorkspace: {},
    opensInSheet: () => false,
  }));
  fixture.opensInSheet = vitest.fn(
    (input: { workspaceKey: string; target: { kind: string; agentId?: string } }) => {
      const state = useWorkspaceLayoutStore.getState();
      const alreadyTab = state.layoutByWorkspace[input.workspaceKey]?.tabs.includes(
        input.target.agentId ?? "",
      );
      return state.layoutMode === "compact" && !alreadyTab;
    },
  );
  useWorkspaceLayoutStore.setState({ opensInSheet: fixture.opensInSheet as never });
  return { useWorkspaceLayoutStore };
});

const { useWorkspaceLayoutStore } = await import("@/stores/workspace-layout-store");
const setLayout = useWorkspaceLayoutStore.setState as unknown as (state: object) => void;

const managed = { kind: "paseo", id: "child-1", serverId: "host" } as SubagentRow;
const native = {
  kind: "provider",
  id: "task-1",
  serverId: "host",
  parentAgentId: "parent",
} as SubagentRow;

afterEach(() => {
  act(() => setLayout({ layoutMode: "wide", layoutByWorkspace: {} }));
  fixture.opensInSheet.mockClear();
});

describe("useSubagentOpensInSheet", () => {
  it("never reports a sheet when there is no workspace to open into", () => {
    act(() => setLayout({ layoutMode: "compact" }));
    const { result } = renderHook(() => useSubagentOpensInSheet(null));

    expect(result.current(managed)).toBe(false);
    expect(fixture.opensInSheet).not.toHaveBeenCalled();
  });

  it("asks the layout whether revealing the row's own target would show a sheet", () => {
    act(() => setLayout({ layoutMode: "compact" }));
    const { result } = renderHook(() => useSubagentOpensInSheet("server:workspace"));

    expect(result.current(managed)).toBe(true);
    expect(result.current(native)).toBe(true);
    expect(fixture.opensInSheet.mock.calls).toEqual([
      [
        {
          workspaceKey: "server:workspace",
          target: { kind: "agent", agentId: "child-1" },
          intent: "reveal",
        },
      ],
      [
        {
          workspaceKey: "server:workspace",
          target: { kind: "provider_subagent", parentAgentId: "parent", subagentId: "task-1" },
          intent: "reveal",
        },
      ],
    ]);
  });

  it("re-renders its rows when the layout mode or the workspace's tabs change the answer", () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useSubagentOpensInSheet("server:workspace");
    });
    expect(result.current(managed)).toBe(false);

    const afterMount = renders;
    act(() => setLayout({ layoutMode: "compact" }));
    expect(renders).toBeGreaterThan(afterMount);
    expect(result.current(managed)).toBe(true);

    // The child is opened as a tab: choosing its row now reveals that tab instead.
    const afterCompact = renders;
    act(() => setLayout({ layoutByWorkspace: { "server:workspace": { tabs: ["child-1"] } } }));
    expect(renders).toBeGreaterThan(afterCompact);
    expect(result.current(managed)).toBe(false);

    // Another workspace's tabs are not this list's concern.
    const afterTab = renders;
    act(() =>
      setLayout({
        layoutByWorkspace: {
          ...useWorkspaceLayoutStore.getState().layoutByWorkspace,
          "server:other": { tabs: [] },
        },
      }),
    );
    expect(renders).toBe(afterTab);
  });
});
