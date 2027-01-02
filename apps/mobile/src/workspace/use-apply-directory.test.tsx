// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DaemonClient,
  WorkspaceDirectoryApplyPayload,
} from "@ait/client/internal/daemon-client";
import { i18n } from "@/i18n/i18next";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { useApplyDirectory } from "./use-apply-directory";

const h = vi.hoisted(() => ({
  supported: true,
  connected: true,
  workspace: {} as Partial<WorkspaceDescriptor>,
  apply: vi.fn<DaemonClient["applyWorkspaceDirectory"]>(),
  confirm: vi.fn<(input: { message: string; destructive?: boolean }) => Promise<boolean>>(),
  toast: { show: vi.fn(), copied: vi.fn(), error: vi.fn() },
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "workspaceDirectoryApply" && h.supported,
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => (h.connected ? { applyWorkspaceDirectory: h.apply } : null),
  }),
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspaceFields: (
    _serverId: string,
    _workspaceId: string,
    project: (workspace: unknown) => unknown,
  ) => project(h.workspace),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: h.confirm }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => h.toast }));

function result(
  fields: Partial<WorkspaceDirectoryApplyPayload> = {},
): WorkspaceDirectoryApplyPayload {
  return {
    requestId: "apply",
    workspaceId: "ws",
    written: 0,
    deleted: 0,
    conflicts: [],
    error: null,
    ...fields,
  };
}

function show() {
  return renderHook(() => useApplyDirectory({ serverId: "host", workspaceId: "ws" })).result;
}

/** Picks the action and waits until the whole flow has settled. */
async function apply() {
  const controller = show();
  act(() => controller.current.apply());
  expect(controller.current.isApplying).toBe(true);
  await waitFor(() => expect(controller.current.isApplying).toBe(false));
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  h.supported = true;
  h.connected = true;
  h.workspace = { isolatedDirectory: { sourceDirectory: "/work/notes" } };
  h.apply.mockReset();
  h.confirm.mockReset();
  h.toast.show.mockReset();
  h.toast.error.mockReset();
});
afterEach(cleanup);

describe("useApplyDirectory", () => {
  it("is offered only on a writable isolated directory of a host that can write it back", () => {
    expect(show().current.isAvailable).toBe(true);
    h.workspace = { ...h.workspace, readOnly: true };
    expect(show().current.isAvailable).toBe(false);
    h.workspace = {};
    expect(show().current.isAvailable).toBe(false);
    h.workspace = { isolatedDirectory: { sourceDirectory: "/work/notes" } };
    h.supported = false;
    expect(show().current.isAvailable).toBe(false);
  });

  it("reports how many files were written and deleted", async () => {
    h.apply.mockResolvedValue(result({ written: 3, deleted: 1 }));
    await apply();
    expect(h.apply).toHaveBeenCalledExactlyOnceWith({ workspaceId: "ws", force: false });
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.toast.show).toHaveBeenCalledExactlyOnceWith(
      "Applied to the original folder. Files written: 3, deleted: 1",
      { variant: "success" },
    );
  });

  it("says when there was nothing to apply", async () => {
    h.apply.mockResolvedValue(result());
    await apply();
    expect(h.toast.show.mock.calls[0]?.[0]).toBe("No changes to apply");
  });

  it("lists the conflicts and overwrites them only after a confirmation", async () => {
    h.apply
      .mockResolvedValueOnce(result({ conflicts: ["a.txt", "docs/b.md"] }))
      .mockResolvedValueOnce(result({ written: 2 }));
    h.confirm.mockResolvedValue(true);
    await apply();
    expect(h.confirm).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        destructive: true,
        message: expect.stringContaining("a.txt\ndocs/b.md\n\nOverwriting"),
      }),
    );
    expect(h.apply.mock.calls.map(([input]) => input.force)).toEqual([false, true]);
    expect(h.toast.show).toHaveBeenCalledOnce();
  });

  it("writes nothing when the overwrite is cancelled", async () => {
    h.apply.mockResolvedValue(result({ conflicts: ["a.txt"] }));
    h.confirm.mockResolvedValue(false);
    await apply();
    expect(h.apply).toHaveBeenCalledOnce();
    expect(h.toast.show).not.toHaveBeenCalled();
    expect(h.toast.error).not.toHaveBeenCalled();
  });

  it("counts the conflicts a dialog has no room for", async () => {
    const conflicts = Array.from({ length: 12 }, (_, index) => `file-${index}.txt`);
    h.apply.mockResolvedValue(result({ conflicts }));
    h.confirm.mockResolvedValue(false);
    await apply();
    const message = h.confirm.mock.calls[0]?.[0].message ?? "";
    expect(message).toContain("file-9.txt\nand 2 more");
    expect(message).not.toContain("file-10.txt");
  });

  it("shows the host's refusal and a missing connection as errors", async () => {
    h.apply.mockResolvedValue(result({ error: "The workspace is archived." }));
    await apply();
    expect(h.toast.error).toHaveBeenLastCalledWith("The workspace is archived.");
    h.connected = false;
    await apply();
    expect(h.toast.error).toHaveBeenCalledTimes(2);
    expect(h.apply).toHaveBeenCalledOnce();
    expect(h.toast.show).not.toHaveBeenCalled();
  });
});
