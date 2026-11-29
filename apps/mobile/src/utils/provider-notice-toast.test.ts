import { describe, expect, it, vi } from "vitest";
import type { ToastApi } from "@/components/toast-host";
import { showProviderNoticeToast } from "./provider-notice-toast";

function createToast() {
  const toast = { error: vi.fn(), show: vi.fn() };
  return { toast, api: toast as unknown as ToastApi };
}

describe("showProviderNoticeToast", () => {
  it("shows nothing when the provider sent no notice", () => {
    const { toast, api } = createToast();

    showProviderNoticeToast(api, null);
    showProviderNoticeToast(api, undefined);

    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.show).not.toHaveBeenCalled();
  });

  it("raises an error notice as an error toast", () => {
    const { toast, api } = createToast();

    showProviderNoticeToast(api, { type: "error", message: "Quota exhausted" });

    expect(toast.error).toHaveBeenCalledWith("Quota exhausted");
    expect(toast.show).not.toHaveBeenCalled();
  });

  it("keeps a warning on screen longer than an informational notice", () => {
    const { toast, api } = createToast();

    showProviderNoticeToast(api, { type: "warning", message: "Falling back to a smaller model" });
    showProviderNoticeToast(api, { type: "info", message: "Model switched" });

    expect(toast.show.mock.calls).toEqual([
      ["Falling back to a smaller model", { variant: "warning", durationMs: 5000 }],
      ["Model switched", { variant: "info", durationMs: undefined }],
    ]);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
