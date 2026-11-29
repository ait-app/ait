/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  layouts: {} as Record<string, unknown>,
  focusTab: null as unknown as (workspaceKey: string, tabId: string) => void,
  focusedChat: null as { draftKey: string; tabId: string } | null,
  resolveInput: null as unknown,
  attachWorkspaceFile: null as unknown as (input: unknown) => Promise<void>,
}));

vi.mock("@/attachments/workspace-file", () => ({
  createWorkspaceFileAttachment: (input: { path: string }) => ({
    kind: "workspace_file",
    path: input.path,
  }),
}));
vi.mock("@/composer/focused-chat-target", () => ({
  resolveFocusedChatTarget: (input: unknown) => {
    h.resolveInput = input;
    return h.focusedChat;
  },
}));
vi.mock("@/stores/draft-store", () => ({
  useDraftStore: {
    getState: () => ({ attachWorkspaceFile: (input: unknown) => h.attachWorkspaceFile(input) }),
  },
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStore: (
    selector: (state: {
      layoutByWorkspace: typeof h.layouts;
      focusTab: typeof h.focusTab;
    }) => unknown,
  ) => selector({ layoutByWorkspace: h.layouts, focusTab: h.focusTab }),
}));

const { useAddFileToChat } = await import("./use-add-file-to-chat");

const layout = { root: "layout" };

beforeEach(() => {
  h.layouts = { "host-a:workspace-a": layout };
  h.focusTab = vi.fn();
  h.focusedChat = { draftKey: "draft:agent-1", tabId: "tab-chat" };
  h.resolveInput = null;
  h.attachWorkspaceFile = vi.fn(async () => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useAddFileToChat", () => {
  it("attaches the file to the focused chat's draft and brings that chat forward", async () => {
    const { result } = renderHook(() =>
      useAddFileToChat({ serverId: "host-a", workspaceId: "workspace-a" }),
    );

    expect(h.resolveInput).toEqual({ serverId: "host-a", layout });
    expect(result.current.canAddToChat).toBe(true);

    await result.current.addFile("src/main.ts");

    expect(h.attachWorkspaceFile).toHaveBeenCalledWith({
      draftKey: "draft:agent-1",
      attachment: { kind: "workspace_file", path: "src/main.ts" },
    });
    expect(h.focusTab).toHaveBeenCalledWith("host-a:workspace-a", "tab-chat");
  });

  it("does not bring the chat forward when attaching fails", async () => {
    h.attachWorkspaceFile = vi.fn(async () => {
      throw new Error("draft is full");
    });
    const { result } = renderHook(() =>
      useAddFileToChat({ serverId: "host-a", workspaceId: "workspace-a" }),
    );

    await expect(result.current.addFile("src/main.ts")).rejects.toThrow("draft is full");
    expect(h.focusTab).not.toHaveBeenCalled();
  });

  it("cannot add when the workspace has no chat to add to", async () => {
    h.focusedChat = null;
    const { result } = renderHook(() =>
      useAddFileToChat({ serverId: "host-a", workspaceId: "workspace-a" }),
    );

    expect(result.current.canAddToChat).toBe(false);

    await result.current.addFile("src/main.ts");

    expect(h.attachWorkspaceFile).not.toHaveBeenCalled();
    expect(h.focusTab).not.toHaveBeenCalled();
  });

  it("looks at no layout, and adds nothing, without a workspace", async () => {
    const { result } = renderHook(() =>
      useAddFileToChat({ serverId: "host-a", workspaceId: null }),
    );

    expect(h.resolveInput).toEqual({ serverId: "host-a", layout: undefined });

    await result.current.addFile("src/main.ts");

    expect(h.attachWorkspaceFile).not.toHaveBeenCalled();
  });
});
