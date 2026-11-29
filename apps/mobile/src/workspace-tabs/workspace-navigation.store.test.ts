import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareWorkspaceTab } from "./workspace-navigation";

const h = vi.hoisted(() => ({ openTab: vi.fn() }));

vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStore: { getState: () => ({ openTab: h.openTab }) },
}));

afterEach(() => {
  vi.clearAllMocks();
});

describe("prepareWorkspaceTab bound to the layout store", () => {
  it("reveals the target in the workspace's layout", () => {
    prepareWorkspaceTab({
      serverId: "server-1",
      workspaceId: "ws-1",
      target: { kind: "agent", agentId: "agent-1" },
      pin: true,
      placement: { mode: "pane", paneId: "pane-2" },
    });

    expect(h.openTab).toHaveBeenCalledExactlyOnceWith({
      workspaceKey: "server-1:ws-1",
      target: { kind: "agent", agentId: "agent-1" },
      intent: "reveal",
      pin: true,
      placement: { mode: "pane", paneId: "pane-2" },
    });
  });

  it("never pins a non-agent target", () => {
    prepareWorkspaceTab({
      serverId: "server-1",
      workspaceId: "ws-1",
      target: { kind: "files" },
      pin: true,
    });

    expect(h.openTab).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ target: { kind: "files" }, pin: false }),
    );
  });

  it("gives a placeholder draft its own id and passes an existing one through", () => {
    prepareWorkspaceTab({
      serverId: "server-1",
      workspaceId: "ws-1",
      target: { kind: "draft", draftId: " new " },
    });
    prepareWorkspaceTab({
      serverId: "server-1",
      workspaceId: "ws-1",
      target: { kind: "draft", draftId: "draft_existing" },
    });

    const [fresh, existing] = h.openTab.mock.calls.map(
      ([input]) => (input as { target: { kind: string; draftId: string } }).target,
    );
    expect(fresh!.kind).toBe("draft");
    expect(fresh!.draftId).toMatch(/^draft_.+/);
    expect(existing).toEqual({ kind: "draft", draftId: "draft_existing" });
  });

  it("opens under an empty key when the workspace cannot be identified", () => {
    prepareWorkspaceTab({ serverId: " ", workspaceId: "ws-1", target: { kind: "files" } });
    expect(h.openTab).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ workspaceKey: "" }),
    );
  });
});
