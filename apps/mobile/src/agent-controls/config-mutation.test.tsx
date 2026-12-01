// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentConfigUncertainError } from "@ait/client/internal/daemon-client";
import type { ToastApi } from "@/components/toast-host";
import { showConfigRequestError, useConfigMutationGate } from "./config-mutation";

const { refreshAgentDirectory } = vi.hoisted(() => ({
  refreshAgentDirectory: vi.fn(async (_input: { serverId: string }) => undefined),
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ refreshAgentDirectory }),
}));

afterEach(() => {
  cleanup();
  refreshAgentDirectory.mockClear();
});

describe("useConfigMutationGate", () => {
  it("runs one configuration task at a time and reports when it is busy", async () => {
    const { result } = renderHook(() => useConfigMutationGate());
    let finish!: () => void;
    const first = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const second = vi.fn(async () => undefined);

    let running!: Promise<void>;
    act(() => {
      running = result.current.run(first);
    });
    expect(result.current.busy).toBe(true);

    await act(() => result.current.run(second));
    expect(second).not.toHaveBeenCalled();

    await act(async () => {
      finish();
      await running;
    });
    expect(result.current.busy).toBe(false);

    await act(() => result.current.run(second));
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("releases the gate when a task fails", async () => {
    const { result } = renderHook(() => useConfigMutationGate());
    await act(async () => {
      await expect(result.current.run(async () => Promise.reject(new Error("no")))).rejects.toThrow(
        "no",
      );
    });
    expect(result.current.busy).toBe(false);
  });
});

describe("showConfigRequestError", () => {
  const toast = (): ToastApi => ({ show: vi.fn(), copied: vi.fn(), error: vi.fn() });
  const t = ((key: string) => key) as never;

  it("shows an ordinary failure as an error toast", () => {
    const api = toast();
    showConfigRequestError(api, t, new Error("model unavailable"), "host");
    expect(api.error).toHaveBeenCalledWith("model unavailable");
    expect(api.show).not.toHaveBeenCalled();
  });

  it("warns about an uncertain result and refreshes the host's agents", async () => {
    const api = toast();
    showConfigRequestError(api, t, new AgentConfigUncertainError(), "host");
    expect(api.show).toHaveBeenCalledWith("agentControls.configResultUnknown", {
      variant: "warning",
      durationMs: 10000,
    });
    expect(api.error).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(refreshAgentDirectory).toHaveBeenCalledWith({ serverId: "host" }),
    );
  });
});
