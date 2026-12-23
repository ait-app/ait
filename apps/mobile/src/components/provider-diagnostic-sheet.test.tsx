// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { ProviderDiagnosticSheet } from "./provider-diagnostic-sheet";

interface AdditionalModel {
  id: string;
  label: string;
}

const host = vi.hoisted(() => ({
  isCompact: false,
  providerConfiguration: undefined as boolean | undefined,
  providerConnections: false,
  entries: undefined as unknown,
  isRefreshing: false,
  refresh: vi.fn(async (_providers?: string[]) => undefined),
  additionalModels: undefined as Array<{ id: string; label: string }> | undefined,
  daemonConfig: undefined as
    | {
        promptSuggestions?: boolean;
        providers?: Record<
          string,
          {
            enabled?: boolean;
            additionalModels?: Array<{ id: string; label: string }>;
            promptSuggestions?: boolean;
            launchCommand?: string;
            shownModels?: string[];
          }
        >;
      }
    | undefined,
  patchConfig: vi.fn(async (_patch: unknown) => undefined),
  client: null as {
    getProviderDiagnostic: (provider: string) => Promise<unknown>;
    manageModelConnections?: ReturnType<typeof vi.fn>;
  } | null,
  refreshPresets: vi.fn(async (_client: unknown, _input: unknown, pending: Promise<unknown>) => {
    await pending;
  }),
  toast: { copied: vi.fn(), error: vi.fn() },
  setClipboard: vi.fn(async (_text: string) => true),
  presetModels: [] as string[],
}));

vi.mock("expo-clipboard", () => ({ setStringAsync: host.setClipboard }));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => host.isCompact,
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => host.toast }));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config:
      host.daemonConfig ??
      (host.additionalModels
        ? {
            providers: {
              codex: { additionalModels: host.additionalModels },
            },
          }
        : null),
    patchConfig: host.patchConfig,
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: host.entries,
    refresh: host.refresh,
    isRefreshing: host.isRefreshing,
  }),
}));
vi.mock("@/data/provider-presets", () => ({
  refreshProviderPresetSettings: host.refreshPresets,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => host.client,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({
      sessions: {
        "server-1": {
          serverInfo: {
            features: {
              providerConfiguration: host.providerConfiguration,
              providerConnections: host.providerConnections,
            },
          },
        },
      },
    }),
}));
vi.mock("./provider-presets-section", () => ({
  ProviderPresetsSection: ({ models }: { models: Array<{ id: string }> }) => {
    host.presetModels = models.map((model) => model.id);
    return null;
  },
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="spinner" />,
}));
vi.mock("@/components/ui/scrollable-code-surface", () => ({
  ScrollableCodeSurface: ({ children }: { children: ReactNode }) => (
    <pre data-testid="diagnostic-output">{children}</pre>
  ),
  SurfaceCard: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    testID,
    options,
    value,
    onChange,
  }: {
    testID: string;
    options: { value: string; label: string }[];
    value: string;
    onChange: (api: string) => void;
  }) => (
    <select data-testid={testID} value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((item) => (
        <option value={item.value} key={item.value}>
          {item.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ children }: { children: React.ReactNode }) =>
    React.createElement("label", null, children),
  FormTextInput: ({
    testID,
    initialValue,
    secureTextEntry,
    onChangeText,
  }: {
    testID: string;
    initialValue: string;
    secureTextEntry: boolean;
    onChangeText: (value: string) => void;
  }) =>
    React.createElement("input", {
      "data-testid": testID,
      defaultValue: initialValue,
      type: secureTextEntry ? "password" : "text",
      onInput: (e: React.FormEvent<HTMLInputElement>) => onChangeText(e.currentTarget.value),
    }),
}));

vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => true) }));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    onPress,
    children,
    disabled,
    testID,
  }: {
    onPress: () => void;
    children: ReactNode;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" onClick={onPress} disabled={disabled} data-testid={testID}>
      {children}
    </button>
  ),
}));

interface SheetHeaderDouble {
  title: string;
  actions?: ReactNode;
  search?: {
    onChange: (value: string) => void;
    placeholder?: string;
    testID?: string;
  };
}

vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    header,
    children,
    footer,
    onClose,
    testID,
  }: {
    visible: boolean;
    header?: SheetHeaderDouble;
    children: ReactNode;
    footer?: ReactNode;
    onClose: () => void;
    testID?: string;
  }) =>
    visible ? (
      <section data-testid={testID}>
        <h1>{header?.title}</h1>
        {header?.actions}
        {header?.search ? (
          <input
            data-testid={header.search.testID}
            placeholder={header.search.placeholder}
            onChange={(event) => header.search?.onChange(event.target.value)}
          />
        ) : null}
        {children}
        <footer>{footer}</footer>
        <button type="button" onClick={onClose}>
          Dismiss sheet
        </button>
      </section>
    ) : null,
  AdaptiveTextInput: ({
    onChangeText,
    onSubmitEditing,
    placeholder,
  }: {
    onChangeText: (value: string) => void;
    onSubmitEditing: () => void;
    placeholder?: string;
  }) => (
    <input
      placeholder={placeholder}
      onChange={(event) => onChangeText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") onSubmitEditing();
      }}
    />
  ),
}));

function entry(overrides: Partial<ProviderSnapshotEntry> = {}): ProviderSnapshotEntry {
  return {
    provider: "codex",
    status: "ready",
    enabled: true,
    label: "Codex",
    models: [
      {
        provider: "codex",
        id: "gpt-5",
        label: "GPT-5",
        description: "Flagship",
      },
      { provider: "codex", id: "gpt-5-mini", label: "GPT-5 mini" },
    ],
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function sheet(props: Partial<React.ComponentProps<typeof ProviderDiagnosticSheet>> = {}) {
  return (
    <ProviderDiagnosticSheet
      provider="codex"
      visible
      onClose={vi.fn()}
      serverId="server-1"
      cwd="/repo"
      {...props}
    />
  );
}

function renderSheet(props: Partial<React.ComponentProps<typeof ProviderDiagnosticSheet>> = {}) {
  const queryClient = new QueryClient();
  const wrap = (node: ReactNode) => (
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>
  );
  const view = render(wrap(sheet(props)));
  return {
    queryClient,
    rerender: (next: Partial<React.ComponentProps<typeof ProviderDiagnosticSheet>> = {}) =>
      view.rerender(wrap(sheet({ ...props, ...next }))),
  };
}

const main = () => within(screen.getByTestId("provider-settings-sheet"));

beforeEach(async () => {
  vi.stubGlobal("React", React);
  host.isCompact = false;
  host.providerConfiguration = undefined;
  host.providerConnections = false;
  host.entries = [entry()];
  host.isRefreshing = false;
  host.additionalModels = undefined;
  host.daemonConfig = undefined;
  host.client = null;
  host.presetModels = [];
  host.refresh.mockImplementation(async () => undefined);
  host.patchConfig.mockImplementation(async () => undefined);
  host.setClipboard.mockImplementation(async () => true);
  host.refreshPresets.mockImplementation(async (_client, _input, pending) => {
    await pending;
  });
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("ProviderDiagnosticSheet model list", () => {
  it("titles the sheet with the provider label and lists discovered and custom models", () => {
    host.additionalModels = [{ id: "local/llama", label: "Local Llama" }];
    renderSheet();

    expect(main().getByRole("heading").textContent).toBe("Codex");
    expect(main().getByText("GPT-5")).toBeTruthy();
    expect(main().getByText("gpt-5-mini")).toBeTruthy();
    expect(main().getByText("Flagship")).toBeTruthy();
    expect(main().getByText("Discovered").parentElement?.textContent).toBe("Discovered2");
    expect(main().getByText("Custom models").parentElement?.textContent).toBe("Custom models1");
    expect(main().getByText("Local Llama")).toBeTruthy();
    expect(host.presetModels).toEqual(["gpt-5", "gpt-5-mini"]);
  });

  it("falls back to the provider id as title when the snapshot has no label", () => {
    host.entries = [entry({ label: undefined })];
    renderSheet();
    expect(main().getByRole("heading").textContent).toBe("codex");
  });

  it("ranks models against the search and says when nothing matches", () => {
    host.additionalModels = [{ id: "local/llama", label: "Local Llama" }];
    renderSheet();
    const search = screen.getByPlaceholderText("Search models");

    fireEvent.change(search, { target: { value: "mini" } });
    expect(main().queryByText("GPT-5")).toBeNull();
    expect(main().getByText("GPT-5 mini")).toBeTruthy();
    expect(main().queryByText("Local Llama")).toBeNull();
    expect(main().getByText("Discovered").parentElement?.textContent).toBe("Discovered1");

    fireEvent.change(search, { target: { value: "llama" } });
    expect(main().getByText("Local Llama")).toBeTruthy();
    expect(main().queryByText("Discovered")).toBeNull();

    fireEvent.change(search, { target: { value: "zzzz" } });
    expect(main().getByText("No models match your search")).toBeTruthy();
  });

  it("clears the search when the sheet is closed and reopened", () => {
    const view = renderSheet();
    fireEvent.change(screen.getByPlaceholderText("Search models"), {
      target: { value: "mini" },
    });
    expect(main().queryByText("GPT-5")).toBeNull();

    view.rerender({ visible: false });
    expect(screen.queryByTestId("provider-settings-sheet")).toBeNull();
    view.rerender({ visible: true });
    expect(main().getByText("GPT-5")).toBeTruthy();
  });

  it("shows a loading state while the first snapshot is still being fetched", () => {
    host.entries = [entry({ status: "loading", models: undefined })];
    renderSheet();
    expect(main().getByText("Loading models...")).toBeTruthy();
    expect((main().getByText("Refreshing...") as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps the last discovered models on screen while the provider reloads", () => {
    const view = renderSheet();
    host.entries = [entry({ status: "loading", models: undefined })];
    view.rerender();
    expect(main().getByText("GPT-5")).toBeTruthy();
    expect(main().queryByText("Loading models...")).toBeNull();
  });

  it("drops the retained models when the sheet moves to another working directory", () => {
    const view = renderSheet();
    host.entries = [entry({ status: "loading", models: undefined })];
    view.rerender({ cwd: "/other" });
    expect(main().queryByText("GPT-5")).toBeNull();
    expect(main().getByText("Loading models...")).toBeTruthy();
  });

  it("shows the provider's error with a retry that refreshes that provider", async () => {
    host.entries = [
      entry({
        status: "error",
        error: "codex is not installed",
        models: [],
      }),
    ];
    renderSheet();
    expect(main().getByText("codex is not installed")).toBeTruthy();

    fireEvent.click(main().getByText("Retry"));
    expect(host.refresh).toHaveBeenCalledWith(["codex"]);
    expect(host.refreshPresets).toHaveBeenCalledWith(
      expect.anything(),
      { serverId: "server-1", provider: "codex", cwd: "/repo" },
      expect.any(Promise),
    );
    await waitFor(() => expect(main().getByText("Retry")).toBeTruthy());
  });

  it("names an error the provider did not explain", () => {
    host.entries = [entry({ status: "error", models: [] })];
    renderSheet();
    expect(main().getByText("Unknown error")).toBeTruthy();
  });

  it("says no models were detected for a provider that reports none", () => {
    host.entries = [];
    renderSheet();
    expect(main().getByText("No models detected")).toBeTruthy();
  });
});

describe("ProviderDiagnosticSheet shown models", () => {
  const routed = (source: string, model: string, label = model) => ({
    provider: "omp",
    id: `${source}/${model}`,
    label,
    description: `${source}/${model}`,
    metadata: { provider: source, modelId: model },
  });
  beforeEach(() => {
    host.entries = [
      entry({
        provider: "omp",
        label: "Oh My Pi",
        models: [
          routed("huggingface", "deepseek-ai/DeepSeek-V3", "DeepSeek-V3"),
          routed("huggingface", "Qwen/Qwen3", "Qwen3"),
          routed("deepseek", "deepseek-flash", "DeepSeek Flash Direct"),
          routed("magpie", "deepseek/deepseek-flash", "DeepSeek Flash via Magpie"),
        ],
      }),
    ];
  });

  it("narrows the list to one service and shows all of its models at once", () => {
    host.daemonConfig = { providers: { omp: {} } };
    renderSheet({ provider: "omp" });
    expect(main().getByTestId("provider-model-source-*").textContent).toBe("All4");
    expect(main().getByTestId("provider-model-source-huggingface").textContent).toBe(
      "huggingface2",
    );

    fireEvent.click(main().getByTestId("provider-model-source-magpie"));
    expect(main().queryByText("DeepSeek-V3")).toBeNull();
    expect(main().getByText("DeepSeek Flash via Magpie")).toBeTruthy();

    fireEvent.click(main().getByTestId("provider-models-show-source"));
    expect(host.patchConfig).toHaveBeenCalledWith({
      providers: { omp: { shownModels: ["magpie/deepseek/deepseek-flash"] } },
    });
  });

  it("checks a model into the shown list and resets the list", () => {
    host.daemonConfig = { providers: { omp: { shownModels: ["magpie/deepseek/deepseek-flash"] } } };
    renderSheet({ provider: "omp" });
    const shown = within(main().getByTestId("provider-models-shown"));
    expect(shown.getByText("DeepSeek Flash via Magpie")).toBeTruthy();
    expect(shown.queryByText("DeepSeek-V3")).toBeNull();

    fireEvent.click(main().getByTestId("provider-model-shown-huggingface/Qwen/Qwen3"));
    expect(host.patchConfig).toHaveBeenLastCalledWith({
      providers: {
        omp: { shownModels: ["magpie/deepseek/deepseek-flash", "huggingface/Qwen/Qwen3"] },
      },
    });

    fireEvent.click(main().getByTestId("provider-models-shown-reset"));
    expect(host.patchConfig).toHaveBeenLastCalledWith({ providers: { omp: { shownModels: [] } } });
  });

  it("offers no checkboxes on a host whose configuration is read-only", () => {
    host.providerConfiguration = false;
    renderSheet({ provider: "omp" });
    expect(main().queryByTestId("provider-models-show-source")).toBeNull();
    fireEvent.click(main().getByTestId("provider-model-shown-huggingface/Qwen/Qwen3"));
    expect(host.patchConfig).not.toHaveBeenCalled();
  });
});

describe("ProviderDiagnosticSheet footer", () => {
  it("shows how long ago the models were fetched and refreshes the label as time passes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-30T10:00:30.000Z"));
    host.entries = [entry({ fetchedAt: "2026-04-30T10:00:00.000Z" })];
    renderSheet();
    const before = main().getByText(/^Updated /).textContent;

    act(() => {
      vi.advanceTimersByTime(120_000); // virtual time
    });
    const after = main().getByText(/^Updated /).textContent;
    expect(after).not.toBe(before);
    expect(after).toContain("2");
  });

  it("stops refreshing the fetched-at label once the sheet is hidden", () => {
    vi.useFakeTimers();
    const view = renderSheet();
    expect(vi.getTimerCount()).toBe(1);
    view.rerender({ visible: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("omits the fetched-at line on a compact layout when nothing was fetched yet", () => {
    renderSheet();
    const wideFooterChildren = main().getByText("Diagnostic").closest("footer")
      ?.firstElementChild?.childElementCount;

    cleanup();
    host.isCompact = true;
    renderSheet();
    const compactFooterChildren = main().getByText("Diagnostic").closest("footer")
      ?.firstElementChild?.childElementCount;
    expect(wideFooterChildren).toBe(2);
    expect(compactFooterChildren).toBe(1);

    cleanup();
    host.entries = [entry({ fetchedAt: new Date().toISOString() })];
    renderSheet();
    expect(main().getByText(/^Updated /)).toBeTruthy();
  });

  it("hides model editing on a host that cannot configure providers", () => {
    host.providerConfiguration = false;
    renderSheet();
    expect(main().queryByText("Add model")).toBeNull();
    expect(main().getByText("Diagnostic")).toBeTruthy();
  });

  it("disables refresh while a refresh runs and re-enables it afterwards", async () => {
    const pending = deferred<undefined>();
    host.refresh.mockReturnValueOnce(pending.promise);
    renderSheet();

    fireEvent.click(main().getByText("Refresh"));
    expect((main().getByText("Refreshing...") as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      pending.resolve(undefined);
      await pending.promise;
    });
    await waitFor(() => expect(main().getByText("Refresh")).toBeTruthy());
    expect(host.toast.error).not.toHaveBeenCalled();
  });

  it.each([
    [new Error("daemon offline"), "daemon offline"],
    ["nope", "Unknown error"],
  ])("reports a failed refresh as a toast: %s", async (cause, message) => {
    host.refreshPresets.mockRejectedValueOnce(cause);
    renderSheet();
    fireEvent.click(main().getByText("Refresh"));
    await waitFor(() => expect(host.toast.error).toHaveBeenCalledWith(message));
    expect(main().getByText("Refresh")).toBeTruthy();
  });
});

describe("ProviderDiagnosticSheet custom models", () => {
  const custom: AdditionalModel[] = [
    { id: "local/llama", label: "Local Llama" },
    { id: "local/qwen", label: "Local Qwen" },
  ];

  it("removes a custom model from the host config and refreshes the provider", async () => {
    host.additionalModels = custom;
    const pending = deferred<undefined>();
    host.patchConfig.mockReturnValueOnce(pending.promise);
    renderSheet();

    const remove = main().getByRole("button", {
      name: "Remove local/llama",
    });
    fireEvent.click(remove);
    expect(host.patchConfig).toHaveBeenCalledWith({
      providers: {
        codex: {
          additionalModels: [{ id: "local/qwen", label: "Local Qwen" }],
        },
      },
    });
    // Only the row being removed is locked.
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    expect(
      main().getByRole("button", { name: "Remove local/qwen" }).getAttribute("aria-disabled"),
    ).toBeNull();

    await act(async () => {
      pending.resolve(undefined);
      await pending.promise;
    });
    await waitFor(() => expect(remove.getAttribute("aria-disabled")).toBeNull());
    expect(host.refresh).toHaveBeenCalledWith(["codex"]);
  });

  it.each([
    [new Error("config is read-only"), "config is read-only"],
    [null, "Failed to save model"],
  ])("reports a failed removal as a toast: %s", async (cause, message) => {
    host.additionalModels = custom;
    host.patchConfig.mockRejectedValueOnce(cause);
    renderSheet();
    fireEvent.click(main().getByRole("button", { name: "Remove local/qwen" }));
    await waitFor(() => expect(host.toast.error).toHaveBeenCalledWith(message));
    expect(host.refresh).not.toHaveBeenCalled();
  });

  it("adds a trimmed model id to the host config and closes the add sheet", async () => {
    host.additionalModels = custom;
    renderSheet();
    fireEvent.click(main().getByText("Add model"));

    const add = within(screen.getByTestId("add-custom-model-sheet"));
    expect((add.getByText("Add") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(add.getByPlaceholderText("e.g. openai/gpt-5"), {
      target: { value: "  openai/gpt-5  " },
    });
    fireEvent.click(add.getByText("Add"));

    expect(host.patchConfig).toHaveBeenCalledWith({
      providers: {
        codex: {
          additionalModels: [...custom, { id: "openai/gpt-5", label: "openai/gpt-5" }],
        },
      },
    });
    await waitFor(() => expect(screen.queryByTestId("add-custom-model-sheet")).toBeNull());
    expect(host.refresh).toHaveBeenCalledWith(["codex"]);
  });

  it("refuses a model id that is already configured, also on submit", () => {
    host.additionalModels = custom;
    renderSheet();
    fireEvent.click(main().getByText("Add model"));
    const add = within(screen.getByTestId("add-custom-model-sheet"));
    const input = add.getByPlaceholderText("e.g. openai/gpt-5");

    fireEvent.change(input, { target: { value: "local/llama" } });
    expect((add.getByText("Add") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(host.patchConfig).not.toHaveBeenCalled();
  });

  it("keeps the add sheet open with the error when saving fails, and clears it on reopen", async () => {
    host.patchConfig.mockRejectedValueOnce(new Error("config is read-only"));
    renderSheet();
    fireEvent.click(main().getByText("Add model"));
    let add = within(screen.getByTestId("add-custom-model-sheet"));
    const input = add.getByPlaceholderText("e.g. openai/gpt-5");
    fireEvent.change(input, { target: { value: "openai/gpt-5" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await add.findByText("config is read-only")).toBeTruthy();
    expect((add.getByText("Add") as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(add.getByText("Cancel"));
    expect(screen.queryByTestId("add-custom-model-sheet")).toBeNull();
    fireEvent.click(main().getByText("Add model"));
    add = within(screen.getByTestId("add-custom-model-sheet"));
    expect(add.queryByText("config is read-only")).toBeNull();
    expect((add.getByText("Add") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows a generic message when saving fails without an error object", async () => {
    host.patchConfig.mockRejectedValueOnce("nope");
    renderSheet();
    fireEvent.click(main().getByText("Add model"));
    const add = within(screen.getByTestId("add-custom-model-sheet"));
    fireEvent.change(add.getByPlaceholderText("e.g. openai/gpt-5"), {
      target: { value: "openai/gpt-5" },
    });
    fireEvent.click(add.getByText("Add"));
    expect(await add.findByText("Failed to save model")).toBeTruthy();
  });

  it("shows that the model is being added while the save is in flight", async () => {
    const pending = deferred<undefined>();
    host.patchConfig.mockReturnValueOnce(pending.promise);
    renderSheet();
    fireEvent.click(main().getByText("Add model"));
    const add = within(screen.getByTestId("add-custom-model-sheet"));
    fireEvent.change(add.getByPlaceholderText("e.g. openai/gpt-5"), {
      target: { value: "openai/gpt-5" },
    });
    fireEvent.click(add.getByText("Add"));

    expect((add.getByText("Adding...") as HTMLButtonElement).disabled).toBe(true);
    expect((add.getByText("Cancel") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      pending.resolve(undefined);
      await pending.promise;
    });
    await waitFor(() => expect(screen.queryByTestId("add-custom-model-sheet")).toBeNull());
  });
});

describe("ProviderDiagnosticSheet diagnostic", () => {
  const diag = () => within(screen.getByTestId("provider-diagnostic-sheet"));

  it("runs the provider diagnostic when opened and shows its output", async () => {
    const pending = deferred<{ diagnostic: string }>();
    const getProviderDiagnostic = vi.fn(() => pending.promise);
    host.client = { getProviderDiagnostic };
    renderSheet();
    fireEvent.click(main().getByText("Diagnostic"));

    expect(getProviderDiagnostic).toHaveBeenCalledWith("codex");
    expect(diag().getByText("Running diagnostic...")).toBeTruthy();
    expect(
      diag().getByRole("button", { name: "Refreshing diagnostic" }).getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      diag().getByRole("button", { name: "Copy diagnostic" }).getAttribute("aria-disabled"),
    ).toBe("true");

    await act(async () => {
      pending.resolve({ diagnostic: "codex 1.2.3\nauth: ok" });
      await pending.promise;
    });
    expect((await diag().findByTestId("diagnostic-output")).textContent).toBe(
      "codex 1.2.3\nauth: ok",
    );
    expect(diag().getByRole("button", { name: "Refresh diagnostic" })).toBeTruthy();
  });

  it("copies the diagnostic and confirms it", async () => {
    host.client = {
      getProviderDiagnostic: vi.fn(async () => ({
        diagnostic: "auth: ok",
      })),
    };
    renderSheet();
    fireEvent.click(main().getByText("Diagnostic"));
    await diag().findByTestId("diagnostic-output");

    fireEvent.click(diag().getByRole("button", { name: "Copy diagnostic" }));
    expect(host.setClipboard).toHaveBeenCalledWith("auth: ok");
    await waitFor(() => expect(host.toast.copied).toHaveBeenCalledWith("diagnostic"));
  });

  it("reports a clipboard failure", async () => {
    host.client = {
      getProviderDiagnostic: vi.fn(async () => ({
        diagnostic: "auth: ok",
      })),
    };
    host.setClipboard.mockRejectedValueOnce(new Error("denied"));
    renderSheet();
    fireEvent.click(main().getByText("Diagnostic"));
    await diag().findByTestId("diagnostic-output");

    fireEvent.click(diag().getByRole("button", { name: "Copy diagnostic" }));
    await waitFor(() => expect(host.toast.error).toHaveBeenCalledWith("Failed to copy diagnostic"));
    expect(host.toast.copied).not.toHaveBeenCalled();
  });

  it("re-runs the diagnostic on refresh, keeping the previous output until the new one arrives", async () => {
    const second = deferred<{ diagnostic: string }>();
    const getProviderDiagnostic = vi
      .fn<(provider: string) => Promise<{ diagnostic: string }>>()
      .mockResolvedValueOnce({ diagnostic: "first run" })
      .mockReturnValueOnce(second.promise);
    host.client = { getProviderDiagnostic };
    renderSheet();
    fireEvent.click(main().getByText("Diagnostic"));
    await diag().findByText("first run");

    fireEvent.click(diag().getByRole("button", { name: "Refresh diagnostic" }));
    expect(diag().getByText("first run")).toBeTruthy();
    await act(async () => {
      second.resolve({ diagnostic: "second run" });
      await second.promise;
    });
    expect(await diag().findByText("second run")).toBeTruthy();
    expect(getProviderDiagnostic).toHaveBeenCalledTimes(2);
  });

  it.each([
    [new Error("provider crashed"), "provider crashed"],
    ["nope", "Failed to fetch diagnostic"],
  ])("shows why the diagnostic could not be fetched: %s", async (cause, message) => {
    host.client = {
      getProviderDiagnostic: vi.fn(async () => Promise.reject(cause)),
    };
    renderSheet();
    fireEvent.click(main().getByText("Diagnostic"));
    expect((await diag().findByTestId("diagnostic-output")).textContent).toBe(message);
  });

  it("has nothing to show or copy without a connection to the host", () => {
    renderSheet();
    fireEvent.click(main().getByText("Diagnostic"));
    expect(diag().getByText("No diagnostic available")).toBeTruthy();

    fireEvent.click(diag().getByRole("button", { name: "Copy diagnostic" }));
    expect(host.setClipboard).not.toHaveBeenCalled();
  });

  it("forgets the output when closed so a reopen starts a fresh run", async () => {
    const getProviderDiagnostic = vi
      .fn<(provider: string) => Promise<{ diagnostic: string }>>()
      .mockResolvedValueOnce({ diagnostic: "first run" })
      .mockReturnValueOnce(new Promise(() => undefined));
    host.client = { getProviderDiagnostic };
    renderSheet();
    fireEvent.click(main().getByText("Diagnostic"));
    await diag().findByText("first run");

    fireEvent.click(diag().getByText("Dismiss sheet"));
    expect(screen.queryByTestId("provider-diagnostic-sheet")).toBeNull();
    fireEvent.click(main().getByText("Diagnostic"));
    expect(diag().queryByText("first run")).toBeNull();
    expect(diag().getByText("Running diagnostic...")).toBeTruthy();
  });

  it("closes its sub-sheets when the provider sheet itself is hidden", () => {
    const view = renderSheet();
    fireEvent.click(main().getByText("Diagnostic"));
    expect(screen.getByTestId("provider-diagnostic-sheet")).toBeTruthy();

    view.rerender({ visible: false });
    expect(screen.queryByTestId("provider-diagnostic-sheet")).toBeNull();
    expect(screen.queryByTestId("add-custom-model-sheet")).toBeNull();
  });
});

describe("DeepSeek Harness launch command", () => {
  const provider = "deepseek-harness";
  const input = () => main().getByTestId("provider-launch-command") as HTMLInputElement;
  const save = () => main().getByRole("button", { name: "Save" }) as HTMLButtonElement;

  beforeEach(() => {
    host.providerConfiguration = false;
    host.entries = [
      entry({
        provider,
        status: "unavailable",
        error: "DeepSeek Harness executable is unavailable",
        models: [],
        supportsLaunchCommand: true,
      }),
    ];
    host.daemonConfig = { providers: {} };
  });

  it("offers both shortcuts before installation and refreshes only after a successful save", async () => {
    const pending = deferred<undefined>();
    host.patchConfig.mockReturnValueOnce(pending.promise);
    renderSheet({ provider });
    expect(main().getByText("DeepSeek Harness executable is unavailable")).toBeTruthy();
    expect(input().value).toBe("");
    expect(save().disabled).toBe(true);
    fireEvent.click(main().getByText("dsh"));
    expect(input().value).toBe("dsh");
    fireEvent.click(main().getByText("npx @deepseek-ai/dsh"));
    expect(input().value).toBe("npx @deepseek-ai/dsh");
    expect(host.patchConfig).not.toHaveBeenCalled();
    fireEvent.click(save());
    expect(host.patchConfig).toHaveBeenCalledExactlyOnceWith({
      providers: { [provider]: { launchCommand: "npx @deepseek-ai/dsh" } },
    });
    expect(save().disabled).toBe(true);
    expect(host.refresh).not.toHaveBeenCalled();
    await act(async () => pending.resolve(undefined));
    expect(host.refresh).toHaveBeenCalledExactlyOnceWith([provider]);
  });

  it("loads a saved command and restores automatic discovery without changing other settings", async () => {
    host.daemonConfig = { providers: { [provider]: { launchCommand: "dsh", enabled: true } } };
    renderSheet({ provider });
    expect(input().value).toBe("dsh");
    fireEvent.click(main().getByText("Automatic"));
    expect(input().value).toBe("");
    await act(async () => fireEvent.click(save()));
    expect(host.patchConfig).toHaveBeenCalledExactlyOnceWith({
      providers: { [provider]: { launchCommand: "" } },
    });
  });

  it("keeps a custom command editable after a failed save and discards unsaved changes on close", async () => {
    host.patchConfig.mockRejectedValueOnce(new Error("invalid"));
    const view = renderSheet({ provider });
    const custom = '"/opt/My Tools/dsh" --flag';
    fireEvent.input(input(), { target: { value: custom } });
    await act(async () => fireEvent.click(save()));
    expect(host.patchConfig).toHaveBeenCalledExactlyOnceWith({
      providers: { [provider]: { launchCommand: custom } },
    });
    expect(host.toast.error).toHaveBeenCalledOnce();
    expect(host.refresh).not.toHaveBeenCalled();
    expect(input().value).toBe(custom);
    expect(save().disabled).toBe(false);
    view.rerender({ visible: false });
    view.rerender({ visible: true });
    expect(input().value).toBe("");
  });

  it.each([false, undefined])(
    "hides the field without host support (%s)",
    (supportsLaunchCommand) => {
      host.entries = [entry({ provider, supportsLaunchCommand })];
      renderSheet({ provider });
      expect(main().queryByTestId("provider-launch-command")).toBeNull();
    },
  );
});

describe("ProviderDiagnosticSheet prompt suggestions toggle", () => {
  beforeEach(() => {
    // What every Ait host reports: it has no generic provider editor.
    host.providerConfiguration = false;
  });

  it("toggles prompt suggestions for a provider that natively supports them", () => {
    host.entries = [entry({ supportsPromptSuggestions: true })];
    host.daemonConfig = {
      promptSuggestions: true,
      providers: { codex: { enabled: true } },
    };
    renderSheet();

    const toggle = main().getByTestId("provider-prompt-suggestions-switch-codex");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(main().queryByText("Add model")).toBeNull();
    fireEvent.click(toggle);
    expect(host.patchConfig).toHaveBeenCalledExactlyOnceWith({
      providers: { codex: { promptSuggestions: false } },
    });
  });

  it("disables the provider switch when host-level prompt suggestions are turned off", () => {
    host.entries = [entry({ supportsPromptSuggestions: true })];
    host.daemonConfig = {
      promptSuggestions: false,
      providers: { codex: { enabled: true, promptSuggestions: true } },
    };
    renderSheet();

    const toggle = main().getByTestId("provider-prompt-suggestions-switch-codex");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(main().getByText(/Host → Agents/i)).toBeTruthy();
  });

  it.each([false, undefined])(
    "hides the toggle when the provider does not support native prompt suggestions: %s",
    (supportsPromptSuggestions) => {
      host.entries = [entry({ supportsPromptSuggestions })];
      host.daemonConfig = {
        promptSuggestions: true,
        providers: { codex: { enabled: true } },
      };
      renderSheet();

      expect(main().queryByTestId("provider-prompt-suggestions-card-codex")).toBeNull();
    },
  );

  it.each([
    ["before the host config loads", undefined],
    ["when the host config has no promptSuggestions key", { providers: { codex: {} } }],
  ])("hides the toggle %s", (_case, daemonConfig) => {
    host.entries = [entry({ supportsPromptSuggestions: true })];
    host.daemonConfig = daemonConfig;
    renderSheet();

    expect(main().queryByTestId("provider-prompt-suggestions-card-codex")).toBeNull();
  });
});

describe("AIT Agent upstream connections", () => {
  const provider = "ait-agent";
  const setup = () => {
    const rpc = vi.fn().mockResolvedValue({ connections: [] });
    host.client = { getProviderDiagnostic: vi.fn(), manageModelConnections: rpc };
    host.entries = [
      entry({ provider, label: "AIT Agent", status: "unavailable", source: "builtin", models: [] }),
    ];
    host.providerConfiguration = false;
    host.providerConnections = true;
    return rpc;
  };

  const panel = () => screen.getByTestId("ait-agent-connections");
  const connectionButton = (name: string) => within(panel()).getByRole("button", { name });
  const field = (key: string) => main().getByTestId(`ait-agent-${key}`) as HTMLInputElement;
  const fillConnectionField = (key: string, value: string) =>
    fireEvent.input(field(key), { target: { value } });

  it("shows a disconnected host instead of loading and lists connections when it returns", async () => {
    const rpc = setup();
    const client = host.client;
    host.client = null;
    const view = renderSheet({ provider });
    expect(within(panel()).getByText("Daemon client is disconnected")).toBeTruthy();
    expect(within(panel()).queryByText(/Loading/)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();

    host.client = client;
    await act(async () => view.rerender());
    expect(rpc).toHaveBeenCalledWith(provider, { type: "list" });
    expect(connectionButton("Add model provider").hasAttribute("disabled")).toBe(false);
    host.client = null;
    view.rerender();
    expect(within(panel()).getByText("Daemon client is disconnected")).toBeTruthy();
  });

  async function openConnectionForm() {
    const rpc = setup();
    await act(async () => {
      renderSheet({ provider });
    });
    expect(rpc).toHaveBeenCalledWith(provider, { type: "list" });
    fireEvent.click(connectionButton("Add model provider"));
    expect(main().queryByTestId("ait-agent-model")).toBeNull();
    expect(field("apiKey").type).toBe("password");
    const fields = { name: "Local", apiKey: "fixture-secret" };
    for (const [key, value] of Object.entries(fields)) fillConnectionField(key, value);
    return {
      rpc,
      connection: { ...fields, api: "openai-completions", baseUrl: "https://api.openai.com/v1" },
    };
  }

  it("displays the upstream model name without the local binding id", () => {
    host.entries = [
      entry({ provider, models: [{ provider, id: "local-binding", label: "OpenAI · gpt-5.4" }] }),
    ];
    renderSheet({ provider });
    expect(main().getByText("OpenAI · gpt-5.4")).toBeTruthy();
    expect(main().queryByText("local-binding")).toBeNull();
  });

  it("never reads connections on other providers, unsupported hosts or closed sheets", () => {
    const rpc = setup();
    host.providerConnections = false;
    const view = renderSheet({ provider });
    expect(screen.queryByTestId("ait-agent-connections")).toBeNull();
    host.providerConnections = true;
    view.rerender({ provider: "codex" });
    view.rerender({ visible: false });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("edits a connection with a fresh key and retains it after failed discovery", async () => {
    const { rpc } = await openConnectionForm();
    const first = {
      name: "Local",
      baseUrl: "https://api.openai.com/v1",
      model: "same-model",
      id: "first",
    };
    const second = {
      name: "Team",
      baseUrl: "https://example.org/v1",
      model: "same-model",
      id: "second",
    };
    rpc.mockResolvedValueOnce({ connections: [first] });
    await act(async () => connectionButton("Save").click());
    expect(connectionButton("Add model provider")).toBeTruthy();
    fireEvent.click(connectionButton("Edit connection"));
    expect(field("name").value).toBe(first.name);
    expect(field("baseUrl").value).toBe(first.baseUrl);
    expect(field("apiKey").value).toBe("");
    expect(connectionButton("Save").hasAttribute("disabled")).toBe(true);
    fillConnectionField("name", second.name);
    fillConnectionField("baseUrl", second.baseUrl);
    fillConnectionField("apiKey", "second-secret");
    rpc.mockRejectedValueOnce(new Error("second-secret"));
    await act(async () => connectionButton("Save").click());
    expect(panel().textContent).not.toContain("second-secret");
    fireEvent.click(connectionButton("Cancel"));
    expect(panel().textContent).toContain("Local · same-model");
    fireEvent.click(connectionButton("Edit connection"));
    expect(field("apiKey").value).toBe("");
    fillConnectionField("name", second.name);
    fillConnectionField("baseUrl", second.baseUrl);
    fillConnectionField("apiKey", "second-secret");
    rpc.mockResolvedValueOnce({ connections: [second] });
    await act(async () => connectionButton("Save").click());
    expect(rpc).toHaveBeenLastCalledWith(provider, {
      type: "save",
      replaceId: first.id,
      connection: {
        name: second.name,
        api: "openai-completions",
        baseUrl: second.baseUrl,
        apiKey: "second-secret",
      },
    });
    expect(panel().textContent).not.toContain("Local · same-model");
    expect(panel().textContent).toContain("Team · same-model");
    expect(panel().textContent).not.toContain("second-secret");
    expect(connectionButton("Add model provider")).toBeTruthy();
  });

  it("keeps each named provider independently editable and removable", async () => {
    const rpc = setup();
    const first = {
      name: "Local",
      baseUrl: "https://api.openai.com/v1",
      model: "same-model",
      id: "first",
    };
    const second = {
      name: "Team",
      baseUrl: "https://example.org/v1",
      model: "same-model",
      id: "second",
    };
    rpc.mockResolvedValueOnce({ connections: [first, second] });
    await act(async () => {
      renderSheet({ provider });
    });
    expect(within(panel()).getAllByRole("button", { name: "Edit connection" })).toHaveLength(2);
    expect(connectionButton("Add model provider")).toBeTruthy();
    expect(within(panel()).getAllByRole("button", { name: "Refresh models" })).toHaveLength(2);
    fireEvent.click(connectionButton("Add model provider"));
    fillConnectionField("name", " local ");
    fillConnectionField("apiKey", "new-key");
    expect(connectionButton("Save").hasAttribute("disabled")).toBe(true);
    fireEvent.click(connectionButton("Cancel"));
    rpc.mockResolvedValueOnce({ connections: [first] });
    await act(async () => within(panel()).getAllByRole("button", { name: "Remove" })[1]!.click());
    expect(rpc).toHaveBeenLastCalledWith(provider, { type: "delete", id: second.id });
    expect(panel().textContent).toContain("Local · same-model");
    expect(connectionButton("Edit connection")).toBeTruthy();
  });

  it("adds a named DeepSeek provider without replacing the existing one or copying its key", async () => {
    const { rpc } = await openConnectionForm();
    const first = {
      id: "first",
      name: "Local",
      baseUrl: "https://api.openai.com/v1",
      model: "same",
    };
    rpc.mockResolvedValueOnce({ connections: [first] });
    await act(async () => connectionButton("Save").click());
    fireEvent.click(connectionButton("Add model provider"));
    fillConnectionField("name", "My DeepSeek");
    fillConnectionField("apiKey", "wrong");
    fireEvent.change(field("api"), { target: { value: "deepseek" } });
    expect(field("apiKey").value).toBe("");
    expect(field("baseUrl").value).toBe("https://api.deepseek.com");
    fillConnectionField("apiKey", "new-key");
    rpc.mockResolvedValueOnce({
      connections: [
        first,
        {
          id: "second",
          name: "My DeepSeek",
          api: "deepseek",
          baseUrl: "https://api.deepseek.com",
          model: "same",
        },
      ],
    });
    await act(async () => connectionButton("Save").click());
    expect(rpc).toHaveBeenLastCalledWith(provider, {
      type: "save",
      connection: {
        name: "My DeepSeek",
        api: "deepseek",
        baseUrl: "https://api.deepseek.com",
        apiKey: "new-key",
      },
    });
    expect(panel().textContent).toContain("Local · same");
    expect(panel().textContent).toContain("My DeepSeek · same");
  });

  it("pins Azure deployments and clears a draft key when the address changes", async () => {
    const { rpc } = await openConnectionForm();
    fireEvent.change(field("api"), { target: { value: "azure-openai-responses" } });
    fillConnectionField("apiKey", "wrong");
    fillConnectionField("baseUrl", "https://sample.openai.azure.com");
    expect(field("apiKey").value).toBe("");
    fillConnectionField("apiKey", "new-key");
    expect(connectionButton("Save").hasAttribute("disabled")).toBe(true);
    fillConnectionField("model", "first， second");
    await act(async () => connectionButton("Save").click());
    expect(rpc).toHaveBeenLastCalledWith(provider, {
      type: "save",
      connection: {
        name: "Local",
        api: "azure-openai-responses",
        baseUrl: "https://sample.openai.azure.com",
        apiKey: "new-key",
        model: "first",
        additionalModels: ["second"],
      },
    });
  });

  it("discovers multiple models with one key and refreshes without resending it", async () => {
    const { rpc, connection } = await openConnectionForm();
    await act(async () => connectionButton("Test connection").click());
    expect(rpc).toHaveBeenLastCalledWith("ait-agent", { type: "test", connection });
    expect(host.refresh).not.toHaveBeenCalled();
    const entry = {
      name: "Local",
      model: "fixture",
      models: ["fixture", "second"],
      baseUrl: connection.baseUrl,
      id: "saved",
    };
    rpc.mockResolvedValueOnce({ connections: [entry] });
    await act(async () => connectionButton("Save").click());
    expect(rpc).toHaveBeenLastCalledWith("ait-agent", { type: "save", connection });
    expect(host.refresh).toHaveBeenCalledWith(["ait-agent"]);
    expect(main().queryByTestId("ait-agent-apiKey")).toBeNull();
    expect(panel().textContent).toContain("Local · 2 models");
    expect(panel().textContent).toContain("fixture, second");
    rpc.mockRejectedValueOnce(new Error("fixture-secret"));
    await act(async () => connectionButton("Refresh models").click());
    expect(rpc).toHaveBeenLastCalledWith("ait-agent", { type: "refresh", id: "saved" });
    expect(panel().textContent).toContain("fixture, second");
    expect(panel().textContent).not.toContain("fixture-secret");
    expect(panel().textContent).toContain(i18n.t("settings.providers.ait.refreshError"));
    rpc.mockResolvedValueOnce({ connections: [{ ...entry, models: ["fixture", "updated"] }] });
    await act(async () => connectionButton("Refresh models").click());
    expect(panel().textContent).toContain("fixture, updated");
    expect(host.refresh).toHaveBeenCalledTimes(2);
    await act(async () => connectionButton("Remove").click());
    expect(rpc).toHaveBeenLastCalledWith("ait-agent", { type: "delete", id: "saved" });
    expect(panel().textContent).not.toContain("Local · 2 models");
  });

  it("keeps the draft and supports a manual model when discovery fails", async () => {
    const { rpc, connection } = await openConnectionForm();
    rpc.mockRejectedValueOnce(new Error("fixture-secret"));
    await act(async () => connectionButton("Save").click());
    expect(panel().textContent).not.toContain("fixture-secret");
    expect(panel().textContent).toContain(i18n.t("settings.providers.ait.discoveryError"));
    expect(host.refresh).not.toHaveBeenCalled();
    act(() => connectionButton("Enter model ID manually").click());
    fillConnectionField("model", "my-model");
    rpc.mockResolvedValueOnce({
      connections: [{ id: "old", name: "Local", baseUrl: connection.baseUrl, model: "my-model" }],
    });
    await act(async () => connectionButton("Save").click());
    expect(rpc).toHaveBeenLastCalledWith("ait-agent", {
      type: "save",
      connection: { ...connection, model: "my-model" },
    });
    expect(panel().textContent).toContain("Local · my-model");
  });
});
