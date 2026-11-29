/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDetachSubagent } from "./use-detach-subagent";

const fixture = vi.hoisted(() => ({
  sessions: {} as Record<string, unknown>,
  toastError: vi.fn(),
  confirm: vi.fn(),
  navigateToAgent: vi.fn(),
}));

vi.mock("@/contexts/toast-context", () => {
  const toast = { error: fixture.toastError };
  return { useToast: () => toast };
});
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: { getState: () => ({ sessions: fixture.sessions }) },
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: fixture.confirm }));
vi.mock("@/navigation/navigate-to-agent", () => ({ navigateToAgent: fixture.navigateToAgent }));

/** Lets the confirm dialog's answer and the calls after it run. */
async function settle() {
  await vi.waitFor(() => expect(fixture.confirm).toHaveBeenCalled());
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  await Promise.resolve();
  await Promise.resolve();
}

let detachAgent: ReturnType<typeof vi.fn<(agentId: string) => Promise<void>>>;

beforeEach(() => {
  detachAgent = vi.fn<(agentId: string) => Promise<void>>().mockResolvedValue(undefined);
  fixture.sessions = {
    host: {
      client: { detachAgent },
      agents: new Map([["child", { id: "child", title: "Write the tests" }]]),
    },
  };
  fixture.confirm.mockResolvedValue(true);
});

afterEach(() => {
  vi.resetAllMocks();
});

describe("useDetachSubagent", () => {
  it("confirms by the subagent's name, detaches it on its host and opens it standalone", async () => {
    const { result } = renderHook(() => useDetachSubagent({ serverId: "host" }));

    result.current("child");
    await settle();

    expect(fixture.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Detach subagent?",
        message: "Write the tests will leave this track and continue as a standalone agent.",
        destructive: false,
      }),
    );
    expect(detachAgent).toHaveBeenCalledWith("child");
    expect(fixture.navigateToAgent).toHaveBeenCalledWith({ serverId: "host", agentId: "child" });
    expect(fixture.toastError).not.toHaveBeenCalled();
  });

  it("does nothing when the reader cancels", async () => {
    fixture.confirm.mockResolvedValue(false);
    const { result } = renderHook(() => useDetachSubagent({ serverId: "host" }));

    result.current("child");
    await settle();

    expect(detachAgent).not.toHaveBeenCalled();
    expect(fixture.navigateToAgent).not.toHaveBeenCalled();
  });

  it("reports a failed detach and does not navigate", async () => {
    detachAgent.mockRejectedValue(new Error("daemon refused"));
    const { result } = renderHook(() => useDetachSubagent({ serverId: "host" }));

    result.current("child");
    await settle();

    expect(fixture.toastError).toHaveBeenCalledWith("daemon refused");
    expect(fixture.navigateToAgent).not.toHaveBeenCalled();
  });

  it("reports a disconnected host instead of detaching", async () => {
    fixture.sessions = {};
    const { result } = renderHook(() => useDetachSubagent({ serverId: "host" }));

    result.current("unknown");
    await settle();

    // With no session there is no title either, so the dialog falls back to a generic name.
    expect(fixture.confirm.mock.calls[0]![0].message).toContain("This subagent");
    expect(fixture.toastError).toHaveBeenCalledWith("workspaceSetup.errors.hostDisconnected");
    expect(fixture.navigateToAgent).not.toHaveBeenCalled();
  });
});
