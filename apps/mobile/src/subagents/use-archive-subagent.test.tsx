/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useArchiveSubagent } from "./use-archive-subagent";

const fixture = vi.hoisted(() => ({
  sessions: {} as Record<string, unknown>,
  toastError: vi.fn(),
  confirm: vi.fn(),
  archiveAgent: vi.fn(),
}));

vi.mock("@/contexts/toast-context", () => {
  const toast = { error: fixture.toastError };
  return { useToast: () => toast };
});
vi.mock("@/hooks/use-archive-agent", () => ({
  useArchiveAgent: () => ({ archiveAgent: fixture.archiveAgent }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: { getState: () => ({ sessions: fixture.sessions }) },
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: fixture.confirm }));

/** Lets the confirm dialog's answer and the calls after it run. */
async function settle() {
  await vi.waitFor(() => expect(fixture.confirm).toHaveBeenCalled());
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  fixture.sessions = {
    host: { agents: new Map([["child", { id: "child", title: "Local child", status: "idle" }]]) },
    remote: {
      agents: new Map([["far", { id: "far", title: "Remote child", status: "running" }]]),
    },
  };
  fixture.confirm.mockResolvedValue(true);
  fixture.archiveAgent.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.resetAllMocks();
});

describe("useArchiveSubagent", () => {
  it("confirms and archives a child on the parent's host by default", async () => {
    const { result } = renderHook(() => useArchiveSubagent({ serverId: "host" }));

    result.current("child");
    await settle();

    expect(fixture.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Archive subagent?",
        message: "Remove Local child from the track. The subagent will be archived.",
        destructive: true,
      }),
    );
    expect(fixture.archiveAgent).toHaveBeenCalledWith({ serverId: "host", agentId: "child" });
  });

  it("archives a child on another host through that host, warning that it is running", async () => {
    const { result } = renderHook(() => useArchiveSubagent({ serverId: "host" }));

    result.current("far", "remote");
    await settle();

    expect(fixture.confirm.mock.calls[0]![0]).toMatchObject({
      title: "Archive running subagent?",
      message: expect.stringContaining("Remote child is still running"),
    });
    expect(fixture.archiveAgent).toHaveBeenCalledWith({ serverId: "remote", agentId: "far" });
  });

  it("does nothing when the reader cancels", async () => {
    fixture.confirm.mockResolvedValue(false);
    const { result } = renderHook(() => useArchiveSubagent({ serverId: "host" }));

    result.current("child");
    await settle();

    expect(fixture.archiveAgent).not.toHaveBeenCalled();
  });

  it("reports a failed archive", async () => {
    fixture.archiveAgent.mockRejectedValue(new Error("archive failed"));
    const { result } = renderHook(() => useArchiveSubagent({ serverId: "host" }));

    result.current("child");
    await settle();

    expect(fixture.toastError).toHaveBeenCalledWith("archive failed");
  });
});
