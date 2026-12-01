import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectAllTabs } from "@/stores/workspace-layout-actions";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { closeBotSessionTab } from "./session-tab";

vi.mock("@react-native-async-storage/async-storage", () => {
  const storage = new Map<string, string>();
  return {
    default: {
      getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
      setItem: vi.fn(async (key: string, value: string) => {
        storage.set(key, value);
      }),
      removeItem: vi.fn(async (key: string) => {
        storage.delete(key);
      }),
    },
  };
});

const KEY = "server-1:ws-bot";

function openAgentTabs(): void {
  const store = useWorkspaceLayoutStore.getState();
  store.openTab({
    workspaceKey: KEY,
    target: { kind: "agent", agentId: "session-a" },
    intent: "reveal",
    pin: true,
  });
  store.openTab({
    workspaceKey: KEY,
    target: { kind: "agent", agentId: "session-b" },
    intent: "background",
  });
}

function openAgentIds(): string[] {
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[KEY];
  if (!layout) return [];
  return collectAllTabs(layout.root).flatMap(({ target }) =>
    target.kind === "agent" ? [target.agentId] : [],
  );
}

beforeEach(() => {
  useWorkspaceLayoutStore.setState({
    layoutByWorkspace: {},
    pinnedAgentIdsByWorkspace: {},
    hiddenAgentIdsByWorkspace: {},
  });
});

afterEach(() => {
  useWorkspaceLayoutStore.setState({
    layoutByWorkspace: {},
    pinnedAgentIdsByWorkspace: {},
    hiddenAgentIdsByWorkspace: {},
  });
});

it("closes the session's tab, unpins it and hides it from reconcile", () => {
  openAgentTabs();
  expect(openAgentIds()).toEqual(["session-a", "session-b"]);
  expect(useWorkspaceLayoutStore.getState().pinnedAgentIdsByWorkspace[KEY]?.has("session-a")).toBe(
    true,
  );

  closeBotSessionTab("server-1", "ws-bot", "session-a");

  const state = useWorkspaceLayoutStore.getState();
  expect(openAgentIds()).toEqual(["session-b"]);
  expect(state.pinnedAgentIdsByWorkspace[KEY]?.has("session-a") ?? false).toBe(false);
  expect(state.hiddenAgentIdsByWorkspace[KEY]?.has("session-a")).toBe(true);
});

it("hides a session that has no open tab without touching other tabs", () => {
  openAgentTabs();
  closeBotSessionTab("server-1", "ws-bot", "session-gone");
  expect(openAgentIds()).toEqual(["session-a", "session-b"]);
  expect(
    useWorkspaceLayoutStore.getState().hiddenAgentIdsByWorkspace[KEY]?.has("session-gone"),
  ).toBe(true);
});

it("does nothing for a workspace without a layout", () => {
  closeBotSessionTab("server-1", "ws-bot", "session-a");
  expect(useWorkspaceLayoutStore.getState().hiddenAgentIdsByWorkspace).toEqual({});
});

it("does nothing for a blank workspace identity", () => {
  openAgentTabs();
  closeBotSessionTab(" ", "ws-bot", "session-a");
  expect(openAgentIds()).toEqual(["session-a", "session-b"]);
  expect(useWorkspaceLayoutStore.getState().hiddenAgentIdsByWorkspace).toEqual({});
});
