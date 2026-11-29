/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MutableDaemonConfig } from "@ait/protocol/messages";
import { i18n } from "@/i18n/i18next";
import { MetadataGenerationPage } from "./metadata-generation-page";

interface ConfiguredProvider {
  provider: string;
  model?: string;
}

const mocks = vi.hoisted(() => ({
  config: null as unknown,
  isLoading: false,
  error: null as Error | null,
  retry: vi.fn(),
  patchConfig: vi.fn(),
  snapshot: {
    entries: [] as unknown[],
    isLoading: false,
    isFetching: false,
    isRefreshing: false,
    refetchIfStale: vi.fn(),
    refresh: vi.fn(),
  },
  showAlert: vi.fn(),
  pick: { provider: "codex", model: "gpt-5" },
}));

vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: mocks.config,
    isLoading: mocks.isLoading,
    error: mocks.error,
    retry: mocks.retry,
    patchConfig: mocks.patchConfig,
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => mocks.snapshot,
}));
vi.mock("@/utils/show-alert", () => ({ showAlert: mocks.showAlert }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onPress }: React.PropsWithChildren<{ onPress?: () => void }>) => (
    <button onClick={onPress}>{children}</button>
  ),
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span role="progressbar" />,
}));
vi.mock("@/components/ui/segmented-control", () => ({
  SegmentedControl: ({
    options,
    value,
    onValueChange,
    testID,
  }: {
    options: { value: string; label: string }[];
    value: string;
    onValueChange: (value: string) => void;
    testID: string;
  }) => (
    <div data-testid={testID}>
      {options.map((option) => (
        <button
          key={option.value}
          aria-pressed={option.value === value}
          onClick={() => onValueChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("@/components/combined-model-selector", () => ({
  CombinedModelSelector: (props: {
    providers: { id: string }[];
    selectedProvider: string;
    selectedModel: string;
    onSelect: (provider: string, model: string) => void;
    isLoading: boolean;
    onOpen: () => void;
    onRetryProvider: (provider: string) => void;
    isRetryingProvider: boolean;
    disabled: boolean;
    serverId: string;
  }) => (
    <div
      data-testid="model-selector"
      data-providers={props.providers.map((provider) => provider.id).join(",")}
      data-selected={`${props.selectedProvider}/${props.selectedModel}`}
      data-loading={String(props.isLoading)}
      data-retrying={String(props.isRetryingProvider)}
      data-disabled={String(props.disabled)}
      data-server={props.serverId}
    >
      <button data-testid="model-selector-open" onClick={props.onOpen} />
      <button
        data-testid="model-selector-pick"
        onClick={() => props.onSelect(mocks.pick.provider, mocks.pick.model)}
      />
      <button data-testid="model-selector-retry" onClick={() => props.onRetryProvider("claude")} />
    </div>
  ),
}));

function configWith(providers: ConfiguredProvider[]): MutableDaemonConfig {
  return { metadataGeneration: { providers } } as unknown as MutableDaemonConfig;
}

function pressed(view: ReturnType<typeof render>): string | null {
  return (
    view.getByTestId("metadata-generation-mode").querySelector('[aria-pressed="true"]')
      ?.textContent ?? null
  );
}

function selector(view: ReturnType<typeof render>): HTMLElement {
  return view.getByTestId("model-selector");
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.config = configWith([]);
  mocks.isLoading = false;
  mocks.error = null;
  mocks.patchConfig.mockResolvedValue(undefined);
  mocks.snapshot = {
    entries: [
      { provider: "codex", label: "Codex", enabled: true, status: "ready", models: [] },
      { provider: "claude", label: "Claude", enabled: false, status: "ready", models: [] },
    ],
    isLoading: false,
    isFetching: false,
    isRefreshing: false,
    refetchIfStale: vi.fn(),
    refresh: vi.fn(),
  };
  mocks.pick = { provider: "codex", model: "gpt-5" };
  await i18n.changeLanguage("en");
});
afterEach(() => cleanup());

describe("MetadataGenerationPage", () => {
  it("shows the config error with a retry instead of the settings", () => {
    mocks.error = new Error("config.json is not valid JSON");
    const view = render(<MetadataGenerationPage serverId="remote" />);
    expect(view.getByTestId("metadata-generation-error").textContent).toContain(
      "config.json is not valid JSON",
    );
    fireEvent.click(view.getByText("Retry"));
    expect(mocks.retry).toHaveBeenCalledOnce();
    expect(view.queryByTestId("metadata-generation-settings")).toBeNull();
  });

  it.each([
    ["while the config loads", true, configWith([])],
    ["before any config has arrived", false, null],
  ])("shows a spinner %s", (_name, isLoading, config) => {
    mocks.isLoading = isLoading;
    mocks.config = config;
    const view = render(<MetadataGenerationPage serverId="remote" />);
    expect(view.getByRole("progressbar")).toBeTruthy();
    expect(view.queryByTestId("metadata-generation-settings")).toBeNull();
  });

  it("is automatic, with no model to choose, when no provider is configured", () => {
    const view = render(<MetadataGenerationPage serverId="remote" />);
    expect(pressed(view)).toBe("Automatic");
    expect(view.getByText("Ait picks a fast available model")).toBeTruthy();
    expect(view.queryByTestId("model-selector")).toBeNull();
  });

  it("is manual on the first configured provider, offering only usable providers", () => {
    mocks.config = configWith([
      { provider: "codex", model: "gpt-5" },
      { provider: "claude", model: "haiku" },
    ]);
    const view = render(<MetadataGenerationPage serverId="remote" />);
    expect(pressed(view)).toBe("Manual");
    expect(view.getByText("Choose the model Ait uses")).toBeTruthy();
    expect(selector(view).getAttribute("data-selected")).toBe("codex/gpt-5");
    expect(selector(view).getAttribute("data-providers")).toBe("codex");
    expect(selector(view).getAttribute("data-server")).toBe("remote");
  });

  it("switching to manual reveals the model selector without saving anything yet", () => {
    const view = render(<MetadataGenerationPage serverId="remote" />);
    fireEvent.click(view.getByText("Manual"));
    expect(pressed(view)).toBe("Manual");
    expect(selector(view).getAttribute("data-selected")).toBe("/");
    expect(mocks.patchConfig).not.toHaveBeenCalled();
  });

  it("switching to automatic clears the configured providers", async () => {
    mocks.config = configWith([{ provider: "codex", model: "gpt-5" }]);
    const view = render(<MetadataGenerationPage serverId="remote" />);
    fireEvent.click(view.getByText("Automatic"));
    expect(pressed(view)).toBe("Automatic");
    await waitFor(() =>
      expect(mocks.patchConfig).toHaveBeenCalledExactlyOnceWith({
        metadataGeneration: { providers: [] },
      }),
    );
  });

  it("saves a picked model as the first choice, keeping the existing fallbacks", async () => {
    mocks.config = configWith([
      { provider: "claude", model: "haiku" },
      { provider: "opencode", model: "small" },
    ]);
    const view = render(<MetadataGenerationPage serverId="remote" />);
    fireEvent.click(view.getByTestId("model-selector-pick"));
    await waitFor(() =>
      expect(mocks.patchConfig).toHaveBeenCalledExactlyOnceWith({
        metadataGeneration: {
          providers: [
            { provider: "codex", model: "gpt-5" },
            { provider: "opencode", model: "small" },
          ],
        },
      }),
    );
  });

  it("saves a provider picked without a model as provider-only", async () => {
    mocks.pick = { provider: "codex", model: "" };
    const view = render(<MetadataGenerationPage serverId="remote" />);
    fireEvent.click(view.getByText("Manual"));
    fireEvent.click(view.getByTestId("model-selector-pick"));
    await waitFor(() =>
      expect(mocks.patchConfig).toHaveBeenCalledExactlyOnceWith({
        metadataGeneration: { providers: [{ provider: "codex" }] },
      }),
    );
  });

  it("locks the selector while a save is in flight", async () => {
    let finish!: () => void;
    mocks.patchConfig.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const view = render(<MetadataGenerationPage serverId="remote" />);
    fireEvent.click(view.getByText("Manual"));
    fireEvent.click(view.getByTestId("model-selector-pick"));
    await waitFor(() => expect(selector(view).getAttribute("data-disabled")).toBe("true"));
    await act(async () => finish());
    expect(selector(view).getAttribute("data-disabled")).toBe("false");
  });

  it("reports a failed save and falls back to the saved mode", async () => {
    mocks.patchConfig.mockRejectedValue(new Error("daemon went away"));
    const view = render(<MetadataGenerationPage serverId="remote" />);
    fireEvent.click(view.getByText("Manual"));
    fireEvent.click(view.getByTestId("model-selector-pick"));
    await waitFor(() =>
      expect(mocks.showAlert).toHaveBeenCalledExactlyOnceWith(
        "Unable to update metadata generation",
        "daemon went away",
      ),
    );
    await waitFor(() => expect(pressed(view)).toBe("Automatic"));
    expect(view.queryByTestId("model-selector")).toBeNull();
  });

  it("drops an unsaved mode choice once the saved provider changes", () => {
    const view = render(<MetadataGenerationPage serverId="remote" />);
    fireEvent.click(view.getByText("Manual"));
    mocks.config = configWith([{ provider: "codex", model: "gpt-5" }]);
    view.rerender(<MetadataGenerationPage serverId="remote" />);
    expect(pressed(view)).toBe("Manual");

    mocks.config = configWith([]);
    view.rerender(<MetadataGenerationPage serverId="remote" />);
    expect(pressed(view)).toBe("Automatic");
  });

  it("refreshes stale provider data when the selector opens, and retries one provider on request", () => {
    mocks.config = configWith([{ provider: "codex", model: "gpt-5" }]);
    const view = render(<MetadataGenerationPage serverId="remote" />);
    fireEvent.click(view.getByTestId("model-selector-open"));
    expect(mocks.snapshot.refetchIfStale).toHaveBeenCalledExactlyOnceWith("codex");
    fireEvent.click(view.getByTestId("model-selector-retry"));
    expect(mocks.snapshot.refresh).toHaveBeenCalledExactlyOnceWith(["claude"]);
  });

  it.each([
    [{ isLoading: true }, "true", "false"],
    [{ isFetching: true }, "true", "false"],
    [{ isRefreshing: true }, "false", "true"],
  ])("passes provider loading state %o to the selector", (state, loading, retrying) => {
    mocks.config = configWith([{ provider: "codex", model: "gpt-5" }]);
    Object.assign(mocks.snapshot, state);
    const view = render(<MetadataGenerationPage serverId="remote" />);
    expect(selector(view).getAttribute("data-loading")).toBe(loading);
    expect(selector(view).getAttribute("data-retrying")).toBe(retrying);
  });
});
