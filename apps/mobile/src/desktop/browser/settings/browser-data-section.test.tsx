/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBrowserStore } from "@/desktop/browser/store";

const mocks = vi.hoisted(() => ({
  toastShow: vi.fn(),
  toastError: vi.fn(),
  confirmDialog: vi.fn(),
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/contexts/toast-context", () => {
  const toast = { show: mocks.toastShow, error: mocks.toastError };
  return { useToast: () => toast };
});
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));

import { BrowserDataSection } from "./browser-data-section";

let clearProfile: ReturnType<typeof vi.fn<(legacyBrowserIds: string[]) => Promise<void>>>;

function clearButton(): HTMLElement {
  const element = screen
    .getByText(/^settings\.general\.browserData\.clear(ing)?$/)
    .closest('[role="button"]');
  if (!(element instanceof HTMLElement)) throw new Error("Expected the clear button");
  return element;
}

beforeEach(() => {
  clearProfile = vi.fn(async () => undefined);
  window.paseoDesktop = { browser: { clearProfile } };
  mocks.toastShow.mockReset();
  mocks.toastError.mockReset();
  mocks.confirmDialog.mockReset().mockResolvedValue(true);
  useBrowserStore.setState({ browsersById: {} });
  useBrowserStore.getState().createBrowser({ initialUrl: "https://a.test" });
  useBrowserStore.getState().createBrowser({ initialUrl: "https://b.test" });
});

afterEach(() => {
  cleanup();
  delete window.paseoDesktop;
  useBrowserStore.setState({ browsersById: {} });
});

describe("BrowserDataSection", () => {
  it("clears the browser profile for every known browser after confirmation", async () => {
    render(<BrowserDataSection />);
    expect(screen.getByText("settings.general.browserData.siteData")).toBeTruthy();

    fireEvent.click(clearButton());

    await waitFor(() =>
      expect(mocks.toastShow).toHaveBeenCalledWith("settings.general.browserData.success", {
        variant: "success",
      }),
    );
    expect(mocks.confirmDialog).toHaveBeenCalledWith({
      title: "settings.general.browserData.confirmTitle",
      message: "settings.general.browserData.confirmMessage",
      confirmLabel: "settings.general.browserData.clear",
      cancelLabel: "common.actions.cancel",
      destructive: true,
    });
    expect(clearProfile).toHaveBeenCalledWith(Object.keys(useBrowserStore.getState().browsersById));
    expect(clearProfile.mock.calls[0]?.[0]).toHaveLength(2);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("keeps the data when the confirmation is declined", async () => {
    mocks.confirmDialog.mockResolvedValue(false);
    render(<BrowserDataSection />);

    fireEvent.click(clearButton());

    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByText("settings.general.browserData.clear")).toBeTruthy(),
    );
    expect(clearProfile).not.toHaveBeenCalled();
    expect(mocks.toastShow).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("shows progress and ignores a second press while clearing", async () => {
    let finish!: () => void;
    clearProfile.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    render(<BrowserDataSection />);

    fireEvent.click(clearButton());
    await waitFor(() => expect(clearProfile).toHaveBeenCalledTimes(1));
    expect(screen.getByText("settings.general.browserData.clearing")).toBeTruthy();
    fireEvent.click(clearButton());
    expect(mocks.confirmDialog).toHaveBeenCalledTimes(1);

    await act(async () => finish());

    expect(screen.getByText("settings.general.browserData.clear")).toBeTruthy();
    expect(clearProfile).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the main process fails", () => clearProfile.mockRejectedValue(new Error("profile locked"))],
    ["the desktop bridge cannot clear profiles", () => (window.paseoDesktop = { browser: {} })],
  ])("reports an error when %s", async (_label, arrange) => {
    arrange();
    render(<BrowserDataSection />);

    fireEvent.click(clearButton());

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith("settings.general.browserData.error"),
    );
    expect(mocks.toastShow).not.toHaveBeenCalled();
    expect(screen.getByText("settings.general.browserData.clear")).toBeTruthy();
  });
});
