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
          }
        >;
      }
    | undefined,
  patchConfig: vi.fn(async (_patch: unknown) => undefined),
  client: null as {
    getProviderDiagnostic: (provider: string) => Promise<unknown>;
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
vi.mock("@/components/ui/button", () => ({
  Button: ({
    onPress,
    children,
    disabled,
  }: {
    onPress: () => void;
    children: ReactNode;
    disabled?: boolean;
  }) => (
    <button type="button" onClick={onPress} disabled={disabled}>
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
