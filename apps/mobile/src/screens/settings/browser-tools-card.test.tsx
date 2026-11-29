/** @vitest-environment jsdom */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MutableDaemonConfig } from "@ait/protocol/messages";
import { i18n } from "@/i18n/i18next";
import { BrowserToolsOptInCard } from "./browser-tools-card";

const mocks = vi.hoisted(() => ({
  connected: true,
  config: null as unknown,
  patchConfig: vi.fn(),
}));

vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: mocks.config, patchConfig: mocks.patchConfig }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => mocks.connected,
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
    testID,
  }: {
    value: boolean;
    onValueChange: (next: boolean) => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    testID?: string;
  }) => (
    <button
      role="switch"
      aria-checked={value}
      aria-label={accessibilityLabel}
      data-testid={testID}
      disabled={disabled}
      onClick={() => onValueChange(!value)}
    />
  ),
}));

function configWith(enabled: boolean): MutableDaemonConfig {
  return { browserTools: { enabled } } as MutableDaemonConfig;
}

function renderCard() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <BrowserToolsOptInCard serverId="remote" />
    </QueryClientProvider>,
  );
}

function toggle(view: ReturnType<typeof render>): HTMLButtonElement {
  return view.getByTestId("host-page-browser-tools-switch") as HTMLButtonElement;
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.connected = true;
  mocks.config = configWith(false);
  await i18n.changeLanguage("en");
});
afterEach(() => cleanup());

describe("BrowserToolsOptInCard", () => {
  it("is hidden while the host is not connected", () => {
    mocks.connected = false;
    const view = renderCard();
    expect(view.container.textContent).toBe("");
  });

  it("is off until the config opts in, and carries the trust warning", () => {
    mocks.config = null;
    const view = renderCard();
    expect(view.getByText("Browser tools")).toBeTruthy();
    expect(view.getByText(/Only enable this for agents you trust\./)).toBeTruthy();
    expect(toggle(view).getAttribute("aria-label")).toBe("Enable browser tools");
    expect(toggle(view).getAttribute("aria-checked")).toBe("false");
  });

  it("reflects an opted-in config", () => {
    mocks.config = configWith(true);
    const view = renderCard();
    expect(toggle(view).getAttribute("aria-checked")).toBe("true");
  });

  it("saves the opt-in, locking the switch and saying so while the save runs", async () => {
    let finish!: (config: MutableDaemonConfig) => void;
    mocks.patchConfig.mockReturnValue(
      new Promise<MutableDaemonConfig>((resolve) => {
        finish = resolve;
      }),
    );
    const view = renderCard();
    fireEvent.click(toggle(view));

    await waitFor(() =>
      expect(view.getByTestId("host-page-browser-tools-loading").textContent).toBe(
        "Updating browser tools…",
      ),
    );
    expect(mocks.patchConfig).toHaveBeenCalledExactlyOnceWith({ browserTools: { enabled: true } });
    expect(toggle(view).disabled).toBe(true);

    await act(async () => finish(configWith(true)));
    await waitFor(() => expect(view.queryByTestId("host-page-browser-tools-loading")).toBeNull());
    expect(toggle(view).disabled).toBe(false);
    expect(view.queryByTestId("host-page-browser-tools-error")).toBeNull();
  });

  it("turns browser tools off again", async () => {
    mocks.config = configWith(true);
    mocks.patchConfig.mockResolvedValue(configWith(false));
    const view = renderCard();
    fireEvent.click(toggle(view));
    await waitFor(() =>
      expect(mocks.patchConfig).toHaveBeenCalledExactlyOnceWith({
        browserTools: { enabled: false },
      }),
    );
  });

  it("shows why a save failed", async () => {
    mocks.patchConfig.mockRejectedValue(new Error("config.json is read-only"));
    const view = renderCard();
    fireEvent.click(toggle(view));
    await waitFor(() =>
      expect(view.getByTestId("host-page-browser-tools-error").textContent).toBe(
        "config.json is read-only",
      ),
    );
    expect(toggle(view).disabled).toBe(false);
  });

  it("treats a save that returned nothing as a lost connection", async () => {
    mocks.patchConfig.mockResolvedValue(null);
    const view = renderCard();
    fireEvent.click(toggle(view));
    await waitFor(() =>
      expect(view.getByTestId("host-page-browser-tools-error").textContent).toBe(
        "Host is not connected",
      ),
    );
  });
});
