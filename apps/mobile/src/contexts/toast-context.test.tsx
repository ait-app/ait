/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showAlert } from "@/utils/show-alert";
import { ToastProvider, useToast } from "./toast-context";

const host = vi.hoisted(() => ({
  api: { show: vi.fn(), copied: vi.fn(), error: vi.fn() },
  toast: null as { id: number; content: string } | null,
  dismiss: vi.fn(),
}));

vi.mock("@/constants/platform", () => ({ isNative: false, isWeb: true }));
vi.mock("@/components/toast-host", () => ({
  useToastHost: () => ({ api: host.api, toast: host.toast, dismiss: host.dismiss }),
  ToastViewport: ({
    toast,
    onDismiss,
  }: {
    toast: { content: string } | null;
    onDismiss: () => void;
  }) =>
    toast ? (
      <button type="button" data-testid="toast" onClick={onDismiss}>
        {toast.content}
      </button>
    ) : null,
}));

const browserAlert = vi.fn();

beforeEach(() => {
  host.toast = null;
  vi.stubGlobal("alert", browserAlert);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("ToastProvider", () => {
  it("gives its children the toast API", () => {
    const { result } = renderHook(() => useToast(), {
      wrapper: ({ children }) => <ToastProvider>{children}</ToastProvider>,
    });

    result.current.error("Could not save");

    expect(result.current).toBe(host.api);
    expect(host.api.error).toHaveBeenCalledExactlyOnceWith("Could not save");
  });

  it("refuses to hand out the API outside the provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => renderHook(() => useToast())).toThrow(
      "useToast must be used within ToastProvider",
    );
  });

  it("renders the current toast beside its children and dismisses it on request", () => {
    host.toast = { id: 1, content: "Copied" };
    render(
      <ToastProvider>
        <span>page</span>
      </ToastProvider>,
    );

    expect(screen.getByText("page")).toBeTruthy();
    fireEvent.click(screen.getByTestId("toast"));

    expect(screen.getByTestId("toast").textContent).toBe("Copied");
    expect(host.dismiss).toHaveBeenCalledOnce();
  });

  it("presents alerts as error toasts that stay up longer than a one-line toast", () => {
    render(<ToastProvider>{null}</ToastProvider>);

    showAlert("Upload failed", "The file is too large.");
    showAlert("Signed out");

    expect(host.api.show).toHaveBeenNthCalledWith(1, "Upload failed\nThe file is too large.", {
      variant: "error",
      durationMs: 6000,
    });
    expect(host.api.show).toHaveBeenNthCalledWith(2, "Signed out", {
      variant: "error",
      durationMs: 6000,
    });
    expect(browserAlert).not.toHaveBeenCalled();
  });

  it("hands alerts back to the browser once it unmounts", () => {
    const { unmount } = render(<ToastProvider>{null}</ToastProvider>);

    unmount();
    showAlert("Upload failed", "The file is too large.");

    expect(host.api.show).not.toHaveBeenCalled();
    expect(browserAlert).toHaveBeenCalledExactlyOnceWith("Upload failed\nThe file is too large.");
  });
});
