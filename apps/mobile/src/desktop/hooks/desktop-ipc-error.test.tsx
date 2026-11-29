/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("@/contexts/toast-context", () => {
  const toast = { show: vi.fn(), error: mocks.toastError };
  return { useToast: () => toast };
});

import { useDesktopIpcErrorReporter, useDesktopIpcQueryErrorToast } from "./desktop-ipc-error";

let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mocks.toastError.mockReset();
  logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useDesktopIpcErrorReporter", () => {
  it("logs the underlying error and shows the user-facing message", () => {
    const { result, rerender } = renderHook(() => useDesktopIpcErrorReporter());
    const report = result.current;
    const failure = new Error("EPIPE");

    report({ error: failure, message: "Could not save settings", logLabel: "[Settings] save" });
    rerender();

    expect(logged).toHaveBeenCalledWith("[Settings] save", failure);
    expect(mocks.toastError).toHaveBeenCalledWith("Could not save settings");
    expect(result.current).toBe(report);
  });
});

describe("useDesktopIpcQueryErrorToast", () => {
  function renderToast(initialError: Error | null) {
    return renderHook(
      ({ error }: { error: Error | null }) =>
        useDesktopIpcQueryErrorToast({
          error,
          message: "Could not load daemon status",
          logLabel: "[Daemon] load",
        }),
      { initialProps: { error: initialError } },
    );
  }

  it("stays silent while the query has no error", () => {
    renderToast(null);

    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalled();
  });

  it("reports each distinct query error exactly once", () => {
    const first = new Error("ipc closed");
    const view = renderToast(first);
    view.rerender({ error: first });
    view.rerender({ error: null });
    view.rerender({ error: first });

    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith("[Daemon] load", first);

    const second = new Error("ipc closed");
    view.rerender({ error: second });

    expect(mocks.toastError).toHaveBeenCalledTimes(2);
    expect(mocks.toastError).toHaveBeenLastCalledWith("Could not load daemon status");
    expect(logged).toHaveBeenLastCalledWith("[Daemon] load", second);
  });
});
