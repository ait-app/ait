/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { useAgentSkills } from "./use-agent-skills";

const runtime = vi.hoisted(() => ({
  connected: true,
  supported: true,
  clients: new Map<string, { getAgentSkillsStatus: ReturnType<typeof vi.fn> }>(),
  toastError: vi.fn(),
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "skillManagement" && runtime.supported,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (serverId: string) => runtime.clients.get(serverId) ?? null,
  useHostRuntimeIsConnected: () => runtime.connected,
}));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: runtime.toastError }),
}));

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {children}
    </QueryClientProvider>
  );
}

describe("host agent skills", () => {
  beforeEach(() => {
    runtime.connected = true;
    runtime.supported = true;
    runtime.clients.clear();
  });

  it("reads status from the selected host client", async () => {
    const local = { getAgentSkillsStatus: vi.fn() };
    const remote = {
      getAgentSkillsStatus: vi.fn(async () => ({
        state: "not-installed",
        ops: [],
        available: ["paseo"],
        installed: [],
        selection: { mode: "all" },
      })),
    };
    runtime.clients.set("local", local);
    runtime.clients.set("remote", remote);

    const { result } = renderHook(() => useAgentSkills("remote"), { wrapper });
    await waitFor(() => expect(result.current.status?.available).toEqual(["paseo"]));
    expect(remote.getAgentSkillsStatus).toHaveBeenCalledOnce();
    expect(local.getAgentSkillsStatus).not.toHaveBeenCalled();
  });

  it("does not call an old host without the capability", async () => {
    runtime.supported = false;
    const client = { getAgentSkillsStatus: vi.fn() };
    runtime.clients.set("old-host", client);

    const { result } = renderHook(() => useAgentSkills("old-host"), { wrapper });
    expect(result.current.supported).toBe(false);
    expect(client.getAgentSkillsStatus).not.toHaveBeenCalled();
  });
});

describe("host agent skills changes", () => {
  const status = (state: string) => ({
    state,
    ops: [],
    available: ["paseo"],
    installed: state === "installed" ? ["paseo"] : [],
    selection: { mode: "all" },
  });
  let consoleError: ReturnType<typeof vi.spyOn>;

  function stableWrapper() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };
  }

  beforeEach(() => {
    runtime.connected = true;
    runtime.supported = true;
    runtime.clients.clear();
    runtime.toastError.mockClear();
    consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    consoleError.mockRestore();
  });

  it("shows the status each change returns and refreshes on request", async () => {
    const client = {
      getAgentSkillsStatus: vi.fn(async () => status("not-installed")),
      reconcileAgentSkills: vi.fn(async () => status("installed")),
      uninstallAgentSkills: vi.fn(async () => status("not-installed")),
      saveAgentSkillsSelection: vi.fn(async () => ({
        ...status("installed"),
        selection: { mode: "custom", skills: ["paseo"] },
      })),
    };
    runtime.clients.set("host", client);
    const { result } = renderHook(() => useAgentSkills("host"), { wrapper: stableWrapper() });
    await waitFor(() => expect(result.current.status?.state).toBe("not-installed"));

    await act(() => result.current.reconcile());
    await waitFor(() => expect(result.current.status?.state).toBe("installed"));

    await act(() => result.current.uninstall());
    await waitFor(() => expect(result.current.status?.state).toBe("not-installed"));

    const selection = { mode: "custom", skills: ["paseo"] } as never;
    await act(async () => {
      await result.current.saveSelection(selection);
    });
    expect(client.saveAgentSkillsSelection).toHaveBeenCalledWith(selection, []);
    await waitFor(() =>
      expect(result.current.status?.selection).toEqual({ mode: "custom", skills: ["paseo"] }),
    );

    await act(() => result.current.refresh());
    expect(client.getAgentSkillsStatus).toHaveBeenCalledTimes(2);
    expect(runtime.toastError).not.toHaveBeenCalled();
  });

  it("reports each failed change with its own message", async () => {
    const failure = new Error("host refused");
    const client = {
      getAgentSkillsStatus: vi.fn(async () => status("installed")),
      reconcileAgentSkills: vi.fn(async () => Promise.reject(failure)),
      uninstallAgentSkills: vi.fn(async () => Promise.reject(failure)),
      saveAgentSkillsSelection: vi.fn(async () => Promise.reject(failure)),
    };
    runtime.clients.set("host", client);
    const { result } = renderHook(() => useAgentSkills("host"), { wrapper: stableWrapper() });
    await waitFor(() => expect(result.current.status).not.toBeNull());

    await act(() => result.current.reconcile());
    await act(() => result.current.uninstall());
    await act(async () => {
      await expect(
        result.current.saveSelection({ mode: "all" } as never, ["old-skill"]),
      ).rejects.toThrow("host refused");
    });

    expect(runtime.toastError.mock.calls).toEqual([
      ["Unable to update orchestration skills."],
      ["Unable to uninstall orchestration skills."],
      ["Unable to save the orchestration skills selection."],
    ]);
    expect(consoleError).toHaveBeenCalledWith("[Agent skills: host]", failure);
    expect(result.current.status?.state).toBe("installed");
  });

  it("refuses changes while the host has no client", async () => {
    const { result } = renderHook(() => useAgentSkills("offline"), { wrapper: stableWrapper() });

    await act(() => result.current.reconcile());
    await act(() => result.current.uninstall());
    await act(async () => {
      await expect(result.current.saveSelection({ mode: "all" } as never)).rejects.toThrow(
        "Connect to this host to manage orchestration skills",
      );
    });

    expect(runtime.toastError).toHaveBeenCalledTimes(3);
    expect(result.current.status).toBeNull();
  });

  it("reports a failed status read once", async () => {
    const client = {
      getAgentSkillsStatus: vi.fn(async () => Promise.reject(new Error("status exploded"))),
    };
    runtime.clients.set("host", client);
    const { result, rerender } = renderHook(() => useAgentSkills("host"), {
      wrapper: stableWrapper(),
    });

    await waitFor(() => expect(result.current.error?.message).toBe("status exploded"));
    rerender();

    expect(runtime.toastError).toHaveBeenCalledOnce();
    expect(runtime.toastError).toHaveBeenCalledWith("Unable to check orchestration skills status.");
  });
});
