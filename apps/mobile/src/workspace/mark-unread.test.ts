import { beforeEach, describe, expect, it, vi } from "vitest";
import { markWorkspaceUnread } from "./mark-unread";

const mocks = vi.hoisted(() => ({
  client: null as null | { markWorkspaceUnread: (workspaceId: string) => Promise<void> },
  markUnread: vi.fn(),
  layoutByWorkspace: {} as Record<string, { focusedPaneId: string | null }>,
  unfocusPane: vi.fn(),
  restorePaneFocus: vi.fn(),
}));

vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getClient: () => mocks.client }),
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStore: {
    getState: () => ({
      layoutByWorkspace: mocks.layoutByWorkspace,
      unfocusPane: mocks.unfocusPane,
      restorePaneFocus: mocks.restorePaneFocus,
    }),
  },
}));

beforeEach(() => {
  mocks.markUnread.mockReset().mockResolvedValue(undefined);
  mocks.client = { markWorkspaceUnread: mocks.markUnread };
  mocks.layoutByWorkspace = { "host:ws-1": { focusedPaneId: "pane-1" } };
  mocks.unfocusPane.mockReset().mockReturnValue("focus-token");
  mocks.restorePaneFocus.mockReset();
});

describe("markWorkspaceUnread", () => {
  it("stops viewing the workspace before asking the host to mark it unread", async () => {
    const order: string[] = [];
    mocks.unfocusPane.mockImplementation(() => {
      order.push("unfocus");
      return "focus-token";
    });
    mocks.markUnread.mockImplementation(async () => {
      order.push("mark");
    });

    await markWorkspaceUnread("host", "ws-1");

    expect(order).toEqual(["unfocus", "mark"]);
    expect(mocks.unfocusPane).toHaveBeenCalledWith("host:ws-1");
    expect(mocks.markUnread).toHaveBeenCalledWith("ws-1");
    expect(mocks.restorePaneFocus).not.toHaveBeenCalled();
  });

  it("leaves the layout alone when no pane of the workspace is focused", async () => {
    mocks.layoutByWorkspace = { "host:ws-1": { focusedPaneId: null } };

    await markWorkspaceUnread("host", "ws-1");

    expect(mocks.unfocusPane).not.toHaveBeenCalled();
    expect(mocks.markUnread).toHaveBeenCalledWith("ws-1");
  });

  it("gives the pane its focus back when the host rejects the mark", async () => {
    mocks.markUnread.mockRejectedValue(new Error("host busy"));

    await expect(markWorkspaceUnread("host", "ws-1")).rejects.toThrow("host busy");

    expect(mocks.restorePaneFocus).toHaveBeenCalledWith("host:ws-1", "focus-token");
  });

  it("rethrows without restoring focus when nothing was unfocused", async () => {
    mocks.layoutByWorkspace = {};
    mocks.markUnread.mockRejectedValue(new Error("host busy"));

    await expect(markWorkspaceUnread("host", "ws-1")).rejects.toThrow("host busy");

    expect(mocks.restorePaneFocus).not.toHaveBeenCalled();
  });

  it("fails before touching the layout when the host is disconnected", async () => {
    mocks.client = null;

    await expect(markWorkspaceUnread("host", "ws-1")).rejects.toThrow(
      "workspace.terminal.hostDisconnected",
    );

    expect(mocks.unfocusPane).not.toHaveBeenCalled();
  });
});
