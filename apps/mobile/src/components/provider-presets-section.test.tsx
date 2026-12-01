// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import type { ProviderPresetEntry, ProviderPresetDescriptor } from "@ait/protocol/messages";
import { ProviderPresetsSection } from "./provider-presets-section";
import {
  providerPresetFeaturesKey,
  providerPresetsQueryKey,
  refreshProviderPresetSettings,
  useProviderPresets,
} from "@/data/provider-presets";

vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    testID,
    options,
    value,
    onChange,
    selectedDisplay,
    disabled,
  }: {
    testID: string;
    options: { id: string; value: string; label: string }[];
    value: string;
    onChange: (value: string) => void;
    selectedDisplay: { label: string } | null;
    disabled?: boolean;
  }) => (
    <select
      data-testid={testID}
      disabled={disabled}
      aria-label={selectedDisplay?.label}
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.id} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
const client = {
  describeProviderPresets: vi.fn(),
  listProviderPresets: vi.fn(),
  saveProviderPreset: vi.fn(),
  deleteProviderPreset: vi.fn(),
  listProviderFeatures: vi.fn(),
};

const host = vi.hoisted(() => ({ supportsPresets: true }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({
      sessions: {
        "host-a": { serverInfo: { features: { providerPresets: host.supportsPresets } } },
      },
    }),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => client,
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: vi.fn() }),
}));
vi.mock("@/utils/error-messages", () => ({
  toErrorMessage: (error: unknown) => String(error),
}));
vi.mock("react-native", () => ({
  Text: ({ children, testID }: { children: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  View: ({ children, testID }: { children: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  StyleSheet: { hairlineWidth: 1 },
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: unknown) => unknown) =>
      factory({
        colors: {
          foreground: "#fff",
          foregroundMuted: "#888",
          destructive: "#f00",
          surface2: "#222",
          border: "#333",
        },
        fontSize: { xs: 11, sm: 12, base: 14 },
        fontWeight: { medium: "500", semibold: "600" },
        spacing: { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24 },
        borderRadius: { md: 6, lg: 8 },
        border: "#333",
      }),
  },
  useUnistyles: () => ({ theme: { colors: { foregroundMuted: "#888" } } }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    leftIcon: _leftIcon,
    accessibilityLabel,
    ...rest
  }: {
    children?: React.ReactNode;
    onPress: () => void;
    disabled?: boolean;
    leftIcon?: unknown;
    accessibilityLabel?: string;
  }) => (
    <button
      disabled={disabled}
      onClick={onPress}
      aria-label={accessibilityLabel}
      data-testid={(rest as { testID?: string }).testID}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    footer,
    testID,
  }: {
    children: React.ReactNode;
    footer?: React.ReactNode;
    testID?: string;
  }) => (
    <div data-testid={testID}>
      {children}
      {footer}
    </div>
  ),
  AdaptiveTextInput: ({
    initialValue,
    placeholder,
    onChangeText,
    editable,
  }: {
    initialValue: string;
    placeholder?: string;
    onChangeText: (value: string) => void;
    editable?: boolean;
  }) => {
    // `editable` defaults to true on the real input; only an explicit false makes it read-only.
    const readOnly = editable === false;
    return (
      <input
        defaultValue={initialValue}
        placeholder={placeholder}
        readOnly={readOnly}
        aria-readonly={readOnly}
        onChange={(event) => onChangeText(event.target.value)}
      />
    );
  },
}));

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

/**
 * Render inside a query provider because the section reads the shared preset store and saving
 * invalidates it.
 */
function renderSection(ui: React.ReactElement) {
  return render(
    <QueryClientProvider client={queryClient}>
      {React.cloneElement(ui as React.ReactElement<{ models?: unknown }>, {
        models: (ui.props as { models?: unknown }).models ?? [
          { provider: "claude", id: "claude-opus-5", label: "Opus" },
        ],
      })}
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  for (const fn of Object.values(client)) fn.mockReset();
  // The store is cached per host and provider, so each case starts from an empty cache.
  queryClient.clear();
  host.supportsPresets = true;
  client.listProviderFeatures.mockResolvedValue({ features: [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function descriptor(overrides: Partial<ProviderPresetDescriptor> = {}): ProviderPresetDescriptor {
  return {
    backend: "ait",
    canCreate: true,
    canEdit: true,
    canDelete: true,
    canRename: true,
    ...overrides,
  };
}

function preset(name: string): ProviderPresetEntry {
  return { name, model: "claude-opus-5", source: "global", editable: true };
}

async function ready(described: ProviderPresetDescriptor, presets: ProviderPresetEntry[] = []) {
  // The store is cached per host and provider; a scenario must not see the previous answer.
  queryClient.clear();
  client.describeProviderPresets.mockResolvedValue({ descriptor: described });
  client.listProviderPresets.mockResolvedValue({ presets });
}

it("lists presets and offers the same controls for a native and an Ait backend", async () => {
  for (const backend of ["native", "ait"] as const) {
    await ready(descriptor({ backend }), [preset("team")]);
    const view = renderSection(<ProviderPresetsSection provider="claude" serverId="host-a" />);
    await waitFor(() => expect(screen.getByText("team")).toBeTruthy());
    expect(screen.getByTestId("provider-preset-team")).toBeTruthy();
    // Identical capability bits must render identical controls, whatever the store is.
    expect(screen.getByTestId("provider-presets-add")).toBeTruthy();
    view.unmount();
  }
});

it("disables exactly the operations the descriptor withholds", async () => {
  await ready(
    descriptor({
      backend: "native",
      canCreate: false,
      canEdit: false,
      canDelete: false,
      canRename: false,
      reason: "This OMP version does not expose the modelpreset command",
    }),
    [preset("team")],
  );
  renderSection(<ProviderPresetsSection provider="omp" serverId="host-a" />);
  await waitFor(() => expect(screen.getByText("team")).toBeTruthy());
  expect(screen.queryByTestId("provider-presets-add")).toBeNull();
  fireEvent.click(screen.getByLabelText("providerControl.viewPreset"));
  expect(screen.getByText("This OMP version does not expose the modelpreset command")).toBeTruthy();
  // A read-only row has neither edit nor delete affordances.
  expect(screen.queryByLabelText("settings.providers.presets.edit")).toBeNull();
  expect(screen.queryByLabelText("settings.providers.presets.remove")).toBeNull();
});

it("shows a create entry in the empty state and saves through the unified request", async () => {
  await ready(descriptor(), []);
  client.saveProviderPreset.mockResolvedValue({ saved: "team" });
  renderSection(<ProviderPresetsSection provider="claude" serverId="host-a" />);
  await waitFor(() => expect(screen.getByTestId("provider-presets-empty")).toBeTruthy());
  fireEvent.click(screen.getByTestId("provider-presets-empty-create"));
  await waitFor(() => expect(screen.getByTestId("provider-preset-save")).toBeTruthy());
  fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "team" } });
  fireEvent.change(screen.getByTestId("provider-preset-model-options"), {
    target: { value: "claude-opus-5" },
  });
  fireEvent.click(screen.getByTestId("provider-preset-save"));
  await waitFor(() =>
    // A create carries no original name; the write also repeats the list's cwd.
    expect(client.saveProviderPreset).toHaveBeenCalledWith(
      "claude",
      { name: "team", model: "claude-opus-5", featureValues: {} },
      undefined,
      {},
    ),
  );
});

it("edits the name and sends the original when the descriptor allows renaming", async () => {
  await ready(descriptor({ canRename: true }), [preset("team")]);
  client.saveProviderPreset.mockResolvedValue({ saved: "squad" });
  renderSection(<ProviderPresetsSection provider="claude" serverId="host-a" />);
  await waitFor(() => expect(screen.getByText("team")).toBeTruthy());
  fireEvent.click(screen.getByLabelText("settings.providers.presets.edit"));
  await waitFor(() => expect(screen.getByTestId("provider-preset-save")).toBeTruthy());

  const nameInput = screen.getAllByRole("textbox")[0] as HTMLInputElement;
  expect(nameInput.readOnly).toBe(false);
  expect(nameInput.value).toBe("team");
  // No read-only explanation is shown when the operation is available.
  expect(screen.queryByText("settings.providers.presets.noRename")).toBeNull();

  fireEvent.change(nameInput, { target: { value: "squad" } });
  fireEvent.click(screen.getByTestId("provider-preset-save"));
  await waitFor(() =>
    expect(client.saveProviderPreset).toHaveBeenCalledWith(
      "claude",
      { name: "squad", model: "claude-opus-5", featureValues: {} },
      undefined,
      { original: "team" },
    ),
  );
});

it("keeps the name read-only without extra helper clutter when renaming is withheld", async () => {
  await ready(descriptor({ backend: "native", canRename: false }), [preset("team")]);
  renderSection(<ProviderPresetsSection provider="omp" serverId="host-a" />);
  await waitFor(() => expect(screen.getByText("team")).toBeTruthy());
  fireEvent.click(screen.getByLabelText("settings.providers.presets.edit"));
  await waitFor(() => expect(screen.getByTestId("provider-preset-save")).toBeTruthy());

  const nameInput = screen.getAllByRole("textbox")[0] as HTMLInputElement;
  expect(nameInput.readOnly).toBe(true);
  expect(nameInput.value).toBe("team");
  expect(screen.queryByText("settings.providers.presets.noRename")).toBeNull();
  expect(screen.queryByText("providerControl.roleRoutingHint")).toBeNull();
});

it("deletes through the same request and refreshes the list", async () => {
  await ready(descriptor(), [preset("team")]);
  client.deleteProviderPreset.mockResolvedValue({ deleted: "team" });
  renderSection(<ProviderPresetsSection provider="claude" serverId="host-a" />);
  await waitFor(() => expect(screen.getByText("team")).toBeTruthy());
  fireEvent.click(screen.getByLabelText("settings.providers.presets.remove"));
  expect(client.deleteProviderPreset).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("provider-preset-confirm-delete"));
  await waitFor(() =>
    expect(client.deleteProviderPreset).toHaveBeenCalledWith("claude", "team", undefined),
  );
  await waitFor(() => expect(client.listProviderPresets.mock.calls.length).toBeGreaterThan(1));
});

it("refuses a create that reuses an existing name instead of overwriting it", async () => {
  await ready(descriptor(), [preset("team")]);
  renderSection(<ProviderPresetsSection provider="claude" serverId="host-a" />);
  await waitFor(() => expect(screen.getByText("team")).toBeTruthy());
  fireEvent.click(screen.getByTestId("provider-presets-add"));
  await waitFor(() => expect(screen.getByTestId("provider-preset-save")).toBeTruthy());

  fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "team" } });
  fireEvent.change(screen.getByTestId("provider-preset-model-options"), {
    target: { value: "claude-opus-5" },
  });
  // The store would upsert, replacing the existing preset's roles and thinking level; the create
  // entry explains the collision and sends nothing.
  expect(screen.getByTestId("provider-preset-name-taken")).toBeTruthy();
  expect(screen.getByTestId("provider-preset-save").hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByTestId("provider-preset-save"));
  expect(client.saveProviderPreset).not.toHaveBeenCalled();

  // Renaming that record is still allowed, because the edit names it as `original`.
  fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "squad" } });
  expect(screen.queryByTestId("provider-preset-name-taken")).toBeNull();
});

it("never branches on the provider identity to decide which controls exist", async () => {
  // Same capabilities plus the same list must render the same tree for two different providers.
  await ready(descriptor({ backend: "native" }), [preset("team")]);
  const native = renderSection(<ProviderPresetsSection provider="omp" serverId="host-a" />);
  await waitFor(() => expect(screen.getByText("team")).toBeTruthy());
  const nativeActions = Array.from(native.container.querySelectorAll("button")).map(
    (button) => button.getAttribute("aria-label") ?? button.textContent,
  );
  native.unmount();
  await ready(descriptor({ backend: "ait" }), [preset("team")]);
  const managed = renderSection(<ProviderPresetsSection provider="claude" serverId="host-a" />);
  await waitFor(() => expect(screen.getByText("team")).toBeTruthy());
  expect(
    Array.from(managed.container.querySelectorAll("button")).map(
      (button) => button.getAttribute("aria-label") ?? button.textContent,
    ),
  ).toEqual(nativeActions);
});

it("offers catalog models and reasoning levels while allowing role overrides to be edited", async () => {
  await ready(descriptor(), []);
  client.listProviderFeatures.mockResolvedValue({
    features: [
      {
        type: "select",
        id: "modelRole.advisor",
        label: "Advisor",
        value: "native",
        options: [
          { id: "native", label: "Native" },
          { id: "unset", label: "Unset" },
          { id: "opus", label: "Opus" },
        ],
      },
    ],
  });
  renderSection(
    <ProviderPresetsSection
      provider="claude"
      serverId="host-a"
      models={[
        {
          provider: "claude",
          id: "opus",
          label: "Opus",
          thinkingOptions: [{ id: "high", label: "High" }],
        },
      ]}
    />,
  );
  await waitFor(() => expect(screen.getByTestId("provider-presets-empty-create")).toBeTruthy());
  fireEvent.click(screen.getByTestId("provider-presets-empty-create"));
  fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "catalog" } });
  fireEvent.change(screen.getByTestId("provider-preset-model-options"), {
    target: { value: "opus" },
  });
  fireEvent.change(screen.getByTestId("provider-preset-thinking-options"), {
    target: { value: "high" },
  });
  expect(screen.getByRole("combobox", { name: "Opus" })).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "schedules.thinking.high" })).toBeTruthy();
  fireEvent.change(screen.getByTestId("provider-preset-add-role"), {
    target: { value: "modelRole.advisor" },
  });
  expect(screen.getByTestId(/^preset-role-name-/).textContent).toBe("Advisor");
  expect(screen.getByTestId(/^preset-role-name-/).tagName).toBe("SPAN");
  expect(screen.queryByTestId("provider-preset-roles")).toBeNull();
  fireEvent.click(screen.getByTestId("provider-preset-save"));
  await waitFor(() =>
    expect(client.saveProviderPreset).toHaveBeenCalledWith(
      "claude",
      {
        name: "catalog",
        model: "opus",
        thinkingOptionId: "high",
        featureValues: { "modelRole.advisor": "native" },
      },
      undefined,
      {},
    ),
  );
});

it("shows project badge and prevents global writes to an overriding project preset", async () => {
  await ready(descriptor({ backend: "native" }), [
    { ...preset("team"), source: "project", editable: false },
  ]);
  renderSection(<ProviderPresetsSection provider="omp" serverId="host-a" cwd="/repo/project" />);
  await waitFor(() => expect(screen.getByText("team")).toBeTruthy());
  expect(screen.getByText("providerControl.sourceProject")).toBeTruthy();
  expect(client.listProviderPresets).toHaveBeenCalledWith("omp", "/repo/project");
  expect(client.listProviderFeatures).toHaveBeenCalledWith({
    provider: "omp",
    cwd: "/repo/project",
  });
  expect(
    (screen.getByLabelText("settings.providers.presets.remove") as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByLabelText("providerControl.viewPreset"));
  expect(screen.queryByTestId("provider-preset-save")).toBeNull();
  expect(screen.getByText("providerControl.projectPresetReadOnly")).toBeTruthy();
  expect(client.saveProviderPreset).not.toHaveBeenCalled();
  expect(client.deleteProviderPreset).not.toHaveBeenCalled();
});

it("keeps native entries read-only when the list has no ownership metadata", async () => {
  await ready(descriptor({ backend: "native" }), [{ name: "team", model: "opus" }]);
  renderSection(<ProviderPresetsSection provider="omp" serverId="host-a" />);
  await screen.findByText("team");
  expect(
    (screen.getByLabelText("settings.providers.presets.remove") as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByLabelText("providerControl.viewPreset"));
  expect(screen.queryByTestId("provider-preset-save")).toBeNull();
  expect(client.deleteProviderPreset).not.toHaveBeenCalled();
  expect(client.saveProviderPreset).not.toHaveBeenCalled();
});

it("disables an open editor while ownership refresh is delayed, then stays read-only on project ownership", async () => {
  await ready(descriptor({ backend: "native" }), [preset("team")]);
  renderSection(<ProviderPresetsSection provider="omp" serverId="host-a" />);
  await screen.findByText("team");
  fireEvent.click(screen.getByLabelText("settings.providers.presets.edit"));
  const save = screen.getByTestId("provider-preset-save") as HTMLButtonElement;
  let resolve: (value: { presets: ProviderPresetEntry[] }) => void = () => undefined;
  client.listProviderPresets.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  let refreshed: Promise<void>;
  await act(async () => {
    refreshed = queryClient.invalidateQueries({ queryKey: ["provider-presets"] });
  });
  await waitFor(() => expect(save.disabled).toBe(true));
  fireEvent.click(save);
  expect(client.saveProviderPreset).not.toHaveBeenCalled();
  await act(async () => {
    resolve({ presets: [{ ...preset("team"), source: "project", editable: false }] });
    await refreshed;
  });
  expect(save.disabled).toBe(true);
  fireEvent.click(save);
  expect(client.saveProviderPreset).not.toHaveBeenCalled();
});

it("keeps cached rows and an open editor read-only after an ownership query fails", async () => {
  await ready(descriptor({ backend: "native" }), [preset("team")]);
  renderSection(<ProviderPresetsSection provider="omp" serverId="host-a" />);
  await screen.findByText("team");
  fireEvent.click(screen.getByLabelText("settings.providers.presets.edit"));
  client.listProviderPresets.mockRejectedValueOnce(new Error("Scope read failed"));
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: ["provider-presets"] });
  });
  await screen.findByText("Scope read failed");
  const save = screen.getByTestId("provider-preset-save") as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.click(save);
  fireEvent.click(screen.getByLabelText("settings.providers.presets.remove"));
  expect(client.saveProviderPreset).not.toHaveBeenCalled();
  expect(client.deleteProviderPreset).not.toHaveBeenCalled();
});

it.each(["save", "delete"] as const)(
  "refreshes ownership and surfaces the error when the backend rejects %s due to a project override",
  async (operation) => {
    await ready(descriptor({ backend: "native" }), [preset("team")]);
    renderSection(<ProviderPresetsSection provider="omp" serverId="host-a" />);
    await screen.findByText("team");
    if (operation === "save") {
      fireEvent.click(screen.getByLabelText("settings.providers.presets.edit"));
      client.saveProviderPreset.mockResolvedValueOnce({
        saved: null,
        error: "Project presets are read-only here",
      });
    } else {
      client.deleteProviderPreset.mockResolvedValueOnce({
        deleted: null,
        error: "Project presets are read-only here",
      });
    }
    client.listProviderPresets.mockResolvedValueOnce({
      presets: [{ ...preset("team"), source: "project", editable: false }],
    });
    fireEvent.click(
      operation === "save"
        ? screen.getByTestId("provider-preset-save")
        : screen.getByLabelText("settings.providers.presets.remove"),
    );
    if (operation === "delete") {
      fireEvent.click(screen.getByTestId("provider-preset-confirm-delete"));
    }
    await waitFor(() =>
      expect(screen.getByText(/Project presets are read-only here/)).toBeTruthy(),
    );
    await waitFor(() =>
      expect(
        (screen.getByLabelText("settings.providers.presets.remove") as HTMLButtonElement).disabled,
      ).toBe(true),
    );
  },
);

it("edits ordered OMP fallback model chains with upstream vendor labels", async () => {
  await ready(descriptor({ backend: "native" }), []);
  client.listProviderFeatures.mockResolvedValue({
    features: [
      {
        type: "select",
        id: "modelRole.default",
        label: "Default model (default)",
        value: "native",
        options: [
          {
            id: "native",
            label: "Use OMP setting",
            metadata: {
              supportsFallbacks: true,
              inheritedFallbacks: ["tokencake-2/deepseek-v4:auto"],
            },
          },
          {
            id: "openai-codex/gpt-6-astra",
            label: "gpt-6-astra · openai-codex/gpt-6-astra",
            metadata: {
              provider: "openai-codex",
              modelId: "gpt-6-astra",
              efforts: ["auto", "high"],
            },
          },
          {
            id: "tokencake-2/deepseek-v4",
            label: "deepseek-v4 · tokencake-2/deepseek-v4",
            metadata: {
              provider: "tokencake-2",
              modelId: "deepseek-v4",
              efforts: ["auto", "low"],
            },
          },
        ],
      },
    ],
  });
  client.saveProviderPreset.mockResolvedValue({ saved: "resilient" });
  renderSection(
    <ProviderPresetsSection
      provider="omp"
      serverId="host-a"
      models={[
        {
          provider: "omp",
          id: '["openai-codex","gpt-6-astra"]',
          label: "gpt-6-astra",
          thinkingOptions: [{ id: "auto", label: "Auto" }],
        },
        {
          provider: "omp",
          id: '["tokencake-2","deepseek-v4"]',
          label: "deepseek-v4",
          thinkingOptions: [{ id: "low", label: "Low" }],
        },
      ]}
    />,
  );
  fireEvent.click(await screen.findByTestId("provider-presets-empty-create"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "resilient" } });
  const mainModelSelect = screen.getByTestId("provider-preset-model-options") as HTMLSelectElement;
  expect(Array.from(mainModelSelect.options).map((opt) => opt.textContent)).toEqual([
    "openai-codex / gpt-6-astra",
    "tokencake-2 / deepseek-v4",
  ]);
  fireEvent.change(mainModelSelect, {
    target: { value: '["openai-codex","gpt-6-astra"]' },
  });
  fireEvent.change(screen.getByTestId("preset-add-fallback-default"), {
    target: { value: "tokencake-2/deepseek-v4" },
  });
  fireEvent.change(screen.getByTestId("preset-fallback-thinking-default-0"), {
    target: { value: "low" },
  });
  fireEvent.change(screen.getByTestId("preset-add-fallback-default"), {
    target: { value: "openai-codex/*" },
  });
  fireEvent.click(screen.getByTestId("preset-fallback-up-default-1"));
  fireEvent.click(screen.getByTestId("provider-preset-save"));
  await waitFor(() =>
    expect(client.saveProviderPreset).toHaveBeenCalledWith(
      "omp",
      {
        name: "resilient",
        model: '["openai-codex","gpt-6-astra"]',
        featureValues: {
          "modelFallback.default": ["openai-codex/*", "tokencake-2/deepseek-v4:low"],
        },
      },
      undefined,
      {},
    ),
  );
});

it("requires confirmation, allows cancel and shows deletion progress and completion", async () => {
  await ready(descriptor(), [preset("team")]);
  let resolve!: (value: unknown) => void;
  client.deleteProviderPreset.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  renderSection(<ProviderPresetsSection provider="claude" serverId="host-a" />);
  await screen.findByText("team");
  fireEvent.click(screen.getByLabelText("settings.providers.presets.remove"));
  expect(client.deleteProviderPreset).not.toHaveBeenCalled();
  expect(screen.getByTestId("provider-preset-delete-confirmation").textContent).toContain("team");
  fireEvent.click(screen.getByText("common.actions.cancel"));
  expect(screen.queryByTestId("provider-preset-confirm-delete")).toBeNull();
  expect(client.deleteProviderPreset).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("settings.providers.presets.remove"));
  fireEvent.click(screen.getByTestId("provider-preset-confirm-delete"));
  await waitFor(() => expect(client.deleteProviderPreset).toHaveBeenCalledOnce());
  expect((screen.getByTestId("provider-preset-confirm-delete") as HTMLButtonElement).disabled).toBe(
    true,
  );
  fireEvent.click(screen.getByTestId("provider-preset-confirm-delete"));
  expect(client.deleteProviderPreset).toHaveBeenCalledOnce();
  await act(async () => {
    resolve({ deleted: "team" });
  });
  await waitFor(() => expect(screen.queryByTestId("provider-preset-confirm-delete")).toBeNull());
  expect(screen.getByTestId("provider-presets-notice")).toBeTruthy();
});

it("releases an in-flight delete when the scope changes and ignores its late result", async () => {
  await ready(descriptor(), [preset("team")]);
  let resolve!: (value: unknown) => void;
  client.deleteProviderPreset.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const view = renderSection(
    <ProviderPresetsSection provider="claude" serverId="host-a" cwd="/repo/one" />,
  );
  await screen.findByText("team");
  fireEvent.click(screen.getByLabelText("settings.providers.presets.remove"));
  fireEvent.click(screen.getByTestId("provider-preset-confirm-delete"));
  await waitFor(() => expect(client.deleteProviderPreset).toHaveBeenCalledOnce());

  view.rerender(
    <QueryClientProvider client={queryClient}>
      <ProviderPresetsSection
        provider="claude"
        serverId="host-a"
        cwd="/repo/two"
        models={[{ provider: "claude", id: "claude-opus-5", label: "Opus" }]}
      />
    </QueryClientProvider>,
  );
  await screen.findByText("team");
  await waitFor(() =>
    expect(
      (screen.getByLabelText("settings.providers.presets.remove") as HTMLButtonElement).disabled,
    ).toBe(false),
  );

  await act(async () => {
    resolve({ error: "old scope failed" });
  });
  expect(screen.queryByTestId("provider-presets-notice")).toBeNull();
  expect(screen.queryByText("old scope failed")).toBeNull();
  expect(
    (screen.getByLabelText("settings.providers.presets.remove") as HTMLButtonElement).disabled,
  ).toBe(false);
});

it("creates and reopens a native preset using only model, role and effort choices", async () => {
  const rows: ProviderPresetEntry[] = [];
  await ready(descriptor({ backend: "native" }), rows);
  client.listProviderPresets.mockImplementation(async () => ({ presets: [...rows] }));
  client.listProviderFeatures.mockResolvedValue({
    features: [
      {
        type: "select",
        id: "modelRole.advisor",
        label: "Advisor",
        value: "native",
        options: [
          { id: "native", label: "Default" },
          { id: "unset", label: "Unassigned" },
          { id: "native/model", label: "Local model" },
          { id: "native/model:high", label: "Local model high" },
        ],
      },
    ],
  });
  client.saveProviderPreset.mockImplementation(async (_provider, stored) => {
    rows.push({ ...stored, source: "global", editable: true });
    return { saved: stored.name };
  });
  renderSection(
    <ProviderPresetsSection
      provider="omp"
      serverId="host-a"
      models={[
        {
          provider: "omp",
          id: '["native","model"]',
          label: "Local model",
          thinkingOptions: [{ id: "high", label: "High" }],
        },
      ]}
    />,
  );
  await screen.findByTestId("provider-presets-empty-create");
  fireEvent.click(screen.getByTestId("provider-presets-empty-create"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "workflow" } });
  fireEvent.change(screen.getByTestId("provider-preset-model-options"), {
    target: { value: '["native","model"]' },
  });
  fireEvent.change(screen.getByTestId("provider-preset-thinking-options"), {
    target: { value: "high" },
  });
  await waitFor(() =>
    expect((screen.getByTestId("provider-preset-add-role") as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.change(screen.getByTestId("provider-preset-add-role"), {
    target: { value: "modelRole.advisor" },
  });
  fireEvent.change(screen.getByTestId(/^preset-role-model-/), {
    target: { value: "native/model" },
  });
  fireEvent.change(screen.getByTestId(/^preset-role-thinking-/), { target: { value: "high" } });
  expect(screen.getByTestId(/^preset-role-name-/).textContent).toBe("Advisor");
  expect(screen.getByTestId(/^preset-role-name-/).tagName).toBe("SPAN");
  expect(screen.queryByTestId("provider-preset-roles")).toBeNull();
  expect(screen.getAllByRole("textbox")).toHaveLength(1);
  fireEvent.click(screen.getByTestId("provider-preset-save"));
  await waitFor(() => expect(screen.queryByTestId("provider-preset-save")).toBeNull());
  expect(rows[0]).toMatchObject({
    model: '["native","model"]',
    thinkingOptionId: "high",
    featureValues: { "modelRole.advisor": "native/model:high" },
  });
  fireEvent.click(screen.getByLabelText("settings.providers.presets.edit"));
  expect((screen.getByTestId("provider-preset-model-options") as HTMLSelectElement).value).toBe(
    '["native","model"]',
  );
  expect((screen.getByTestId(/^preset-role-model-/) as HTMLSelectElement).value).toBe(
    "native/model",
  );
  expect((screen.getByTestId(/^preset-role-thinking-/) as HTMLSelectElement).value).toBe("high");
  fireEvent.click(screen.getByTestId(/^preset-role-remove-/));
  expect(screen.queryByTestId(/^preset-role-model-/)).toBeNull();
  fireEvent.click(screen.getByTestId("provider-preset-save"));
  await waitFor(() => expect(rows).toHaveLength(2));
  expect(rows[1]?.featureValues).toEqual({});
});

it("starts native presets with a fixed roster of configured roles and resolved default previews", async () => {
  await ready(descriptor({ backend: "native" }));
  client.listProviderFeatures.mockResolvedValue({
    features: [
      {
        type: "select",
        id: "modelRole.smol",
        label: "Fast model (smol)",
        value: "native",
        options: [
          {
            id: "native",
            label: "Use native default",
            metadata: {
              nativeSelector: "provider/model:high",
              resolvedSelector: "provider/model:high",
            },
          },
          { id: "provider/model", label: "Model" },
          { id: "provider/model:high", label: "Model (high)" },
        ],
      },
    ],
  });
  renderSection(
    <ProviderPresetsSection
      provider="omp"
      serverId="host-a"
      models={[{ provider: "omp", id: '["provider","model"]', label: "Fast model" }]}
    />,
  );
  await screen.findByTestId("provider-presets-empty-create");
  fireEvent.click(screen.getByTestId("provider-presets-empty-create"));
  const identity = await screen.findByTestId("preset-role-name-initial-modelRole.smol");
  expect(identity.textContent).toBe("Fast");
  expect(identity.tagName).toBe("SPAN");
  expect((screen.getByTestId(/^preset-role-model-/) as HTMLSelectElement).value).toBe("native");
  expect((screen.getByTestId(/^preset-role-thinking-/) as HTMLSelectElement).disabled).toBe(true);
  fireEvent.click(screen.getByTestId(/^preset-role-remove-/));
  expect(screen.queryByTestId(/^preset-role-model-/)).toBeNull();
  fireEvent.change(screen.getByTestId("provider-preset-add-role"), {
    target: { value: "modelRole.smol" },
  });
  expect(screen.getByTestId(/^preset-role-name-/).textContent).toBe("Fast");
});

it("does not show OMP worker routing in an Ait-managed provider editor", async () => {
  await ready(descriptor(), [preset("team")]);
  renderSection(<ProviderPresetsSection provider="claude" serverId="host-a" />);
  await waitFor(() => expect(screen.getByText("team")).toBeTruthy());
  fireEvent.click(screen.getByLabelText("settings.providers.presets.edit"));
  await waitFor(() => expect(screen.getByTestId("provider-preset-save")).toBeTruthy());
  expect(screen.queryByText("providerControl.roleRoutingHint")).toBeNull();
});

it("validates native names before saving and offers an OMP-compatible example", async () => {
  await ready(descriptor({ backend: "native" }), [preset("team")]);
  renderSection(
    <ProviderPresetsSection
      provider="omp"
      serverId="host-a"
      models={[{ provider: "omp", id: "model-a", label: "Model A" }]}
    />,
  );
  fireEvent.click(await screen.findByTestId("provider-presets-add"));
  const name = screen.getByPlaceholderText("TeamDefault");
  fireEvent.change(name, { target: { value: "团队默认" } });
  expect(screen.getByTestId("provider-preset-invalid-name")).toBeTruthy();
  expect((screen.getByTestId("provider-preset-save") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(name, { target: { value: "Team Default" } });
  expect(screen.getByTestId("provider-preset-invalid-name")).toBeTruthy();
  fireEvent.change(name, { target: { value: "Team_Default-2" } });
  expect(screen.queryByTestId("provider-preset-invalid-name")).toBeNull();
  expect(client.saveProviderPreset).not.toHaveBeenCalled();
});

it("withholds preset controls and requests on hosts without the advertised capability", async () => {
  host.supportsPresets = false;
  await ready(descriptor(), [preset("team")]);
  renderSection(<ProviderPresetsSection provider="omp" serverId="host-a" />);
  expect(screen.queryByTestId("provider-presets-section")).toBeNull();
  expect(client.describeProviderPresets).not.toHaveBeenCalled();
  expect(client.listProviderPresets).not.toHaveBeenCalled();
  expect(client.listProviderFeatures).not.toHaveBeenCalled();
});

it("keeps editing disabled after role discovery fails, preserving the stored snapshot", async () => {
  await ready(descriptor(), [preset("team")]);
  client.listProviderFeatures.mockRejectedValue(new Error("Catalog unavailable"));
  renderSection(<ProviderPresetsSection provider="omp" serverId="host-a" />);
  await screen.findByText("providerControl.roleChoicesFailed");
  fireEvent.click(screen.getByLabelText("settings.providers.presets.edit"));
  expect((screen.getByTestId("provider-preset-save") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByTestId("provider-preset-save"));
  expect(client.saveProviderPreset).not.toHaveBeenCalled();
});

it("retains explicit unassigned roles and unresolved values when saving an existing preset", async () => {
  const stored = {
    ...preset("team"),
    model: "retired-model",
    thinkingOptionId: "future-effort",
    featureValues: {
      "modelRole.advisor": "unset",
      "modelRole.future": "unknown/model:turbo",
      "modelRole.opaque": { model: "future-model" },
      futureFeature: { enabled: true },
    },
  };
  await ready(descriptor(), [stored]);
  client.saveProviderPreset.mockResolvedValue({ saved: "team" });
  renderSection(<ProviderPresetsSection provider="omp" serverId="host-a" />);
  fireEvent.click(await screen.findByLabelText("settings.providers.presets.edit"));
  expect(screen.getAllByTestId(/^preset-role-model-/)).toHaveLength(2);
  fireEvent.click(screen.getByTestId("provider-preset-save"));
  await waitFor(() =>
    expect(client.saveProviderPreset).toHaveBeenCalledWith(
      "omp",
      {
        name: "team",
        model: stored.model,
        thinkingOptionId: stored.thinkingOptionId,
        featureValues: stored.featureValues,
      },
      undefined,
      { original: "team" },
    ),
  );
});

it("rejects renaming a preset to another stored name before sending a mutation", async () => {
  await ready(descriptor(), [preset("team"), preset("other")]);
  renderSection(<ProviderPresetsSection provider="omp" serverId="host-a" />);
  await screen.findByText("team");
  fireEvent.click(screen.getAllByLabelText("settings.providers.presets.edit")[0]);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "other" } });
  expect(screen.getByTestId("provider-preset-name-taken")).toBeTruthy();
  expect((screen.getByTestId("provider-preset-save") as HTMLButtonElement).disabled).toBe(true);
  expect(client.saveProviderPreset).not.toHaveBeenCalled();
});

it("refreshes other readers of the provider preset list after create and delete", async () => {
  const rows: ProviderPresetEntry[] = [];
  await ready(descriptor(), []);
  client.listProviderPresets.mockImplementation(async () => ({ presets: [...rows] }));
  client.saveProviderPreset.mockImplementation(async (_provider, stored) => {
    rows.push({ ...stored, source: "ait", editable: true });
    return { saved: stored.name };
  });
  client.deleteProviderPreset.mockImplementation(async (_provider, name) => {
    rows.splice(
      rows.findIndex((row) => row.name === name),
      1,
    );
    return { deleted: name };
  });
  function Reader() {
    const { snapshot } = useProviderPresets({ serverId: "host-a", provider: "omp", cwd: null });
    return (
      <output data-testid="preset-reader">
        {snapshot?.presets.map((row) => row.name).join(",")}
      </output>
    );
  }
  render(
    <QueryClientProvider client={queryClient}>
      <ProviderPresetsSection
        provider="omp"
        serverId="host-a"
        models={[{ provider: "omp", id: "claude-opus-5", label: "Opus" }]}
      />
      <Reader />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByTestId("provider-presets-empty-create"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "shared" } });
  fireEvent.change(screen.getByTestId("provider-preset-model-options"), {
    target: { value: "claude-opus-5" },
  });
  fireEvent.click(screen.getByTestId("provider-preset-save"));
  await waitFor(() => expect(screen.getByTestId("preset-reader").textContent).toBe("shared"));
  fireEvent.click(screen.getByLabelText("settings.providers.presets.remove"));
  fireEvent.click(screen.getByTestId("provider-preset-confirm-delete"));
  await waitFor(() => expect(screen.getByTestId("preset-reader").textContent).toBe(""));
});

it("waits for the refreshed model catalog before retrying native role discovery", async () => {
  let modelReady = false;
  let finishModels!: () => void;
  const models = new Promise<void>((resolve) => {
    finishModels = () => {
      modelReady = true;
      resolve();
    };
  });
  const featuresKey = providerPresetFeaturesKey("host-a", "omp");
  queryClient.setQueryData(featuresKey, []);
  const reads: boolean[] = [];
  const observer = new QueryObserver(queryClient, {
    queryKey: featuresKey,
    staleTime: Infinity,
    queryFn: async () => {
      reads.push(modelReady);
      return [];
    },
  });
  const unsubscribe = observer.subscribe(() => {});
  const refreshing = refreshProviderPresetSettings(
    queryClient,
    { serverId: "host-a", provider: "omp" },
    models,
  );
  expect(reads).toEqual([]);
  finishModels();
  await refreshing;
  expect(reads).toEqual([true]);
  unsubscribe();
});

it("reports catalog and native store failures during an explicit settings refresh", async () => {
  await expect(
    refreshProviderPresetSettings(
      queryClient,
      { serverId: "host-a", provider: "omp" },
      Promise.reject(new Error("Catalog unavailable")),
    ),
  ).rejects.toThrow("Catalog unavailable");
  queryClient.setQueryData(providerPresetsQueryKey("host-a", "omp", null), {
    snapshot: { descriptor: descriptor(), presets: [] },
    error: "Native store unavailable",
  });
  await expect(
    refreshProviderPresetSettings(queryClient, { serverId: "host-a", provider: "omp" }),
  ).rejects.toThrow("Native store unavailable");
});

function ompFallbackFeatures() {
  return {
    features: [
      {
        type: "select",
        id: "modelRole.default",
        label: "Default model (default)",
        value: "native",
        options: [
          { id: "native", label: "Use OMP setting", metadata: { supportsFallbacks: true } },
          {
            id: "openai-codex/gpt-6-astra",
            label: "gpt-6-astra",
            metadata: { provider: "openai-codex", modelId: "gpt-6-astra", efforts: ["high"] },
          },
          {
            id: "tokencake-2/deepseek-v4",
            label: "deepseek-v4",
            metadata: { provider: "tokencake-2", modelId: "deepseek-v4", efforts: ["low"] },
          },
          {
            id: "tokencake-2/glm-5",
            label: "glm-5",
            metadata: { provider: "tokencake-2", modelId: "glm-5", efforts: ["low"] },
          },
        ],
      },
      {
        type: "select",
        id: "modelRole.advisor",
        label: "Advisor",
        value: "native",
        options: [
          { id: "native", label: "Native", metadata: { supportsFallbacks: true } },
          { id: "tokencake-2/deepseek-v4", label: "deepseek-v4" },
        ],
      },
    ],
  };
}

it("reorders, replaces and removes fallbacks, and drops a removed role's chain", async () => {
  await ready(descriptor({ backend: "native" }), []);
  client.listProviderFeatures.mockResolvedValue(ompFallbackFeatures());
  client.saveProviderPreset.mockResolvedValue({ saved: "chain" });
  renderSection(
    <ProviderPresetsSection
      provider="omp"
      serverId="host-a"
      models={[{ provider: "omp", id: "gpt-6-astra", label: "gpt-6-astra" }]}
    />,
  );
  fireEvent.click(await screen.findByTestId("provider-presets-empty-create"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "chain" } });
  fireEvent.change(screen.getByTestId("provider-preset-model-options"), {
    target: { value: "gpt-6-astra" },
  });
  const addFallback = (value: string) =>
    fireEvent.change(screen.getByTestId("preset-add-fallback-default"), { target: { value } });
  addFallback("tokencake-2/deepseek-v4");
  addFallback("openai-codex/gpt-6-astra");
  addFallback("openai-codex/*");

  // Move the first down, replace the (now) first model, then drop the last.
  fireEvent.click(screen.getByTestId("preset-fallback-down-default-0"));
  fireEvent.change(screen.getByTestId("preset-fallback-model-default-0"), {
    target: { value: "tokencake-2/glm-5" },
  });
  fireEvent.click(screen.getByTestId("preset-fallback-remove-default-2"));
  // The last row cannot move down, the first cannot move up.
  fireEvent.click(screen.getByTestId("preset-fallback-down-default-1"));
  fireEvent.click(screen.getByTestId("preset-fallback-up-default-0"));

  // An advisor role with its own chain; removing the role removes the chain with it.
  fireEvent.change(screen.getByTestId("provider-preset-add-role"), {
    target: { value: "modelRole.advisor" },
  });
  fireEvent.change(screen.getByTestId("preset-add-fallback-advisor"), {
    target: { value: "tokencake-2/deepseek-v4" },
  });
  fireEvent.click(screen.getByTestId(/^preset-role-remove-/));
  expect(screen.queryByTestId("preset-fallbacks-advisor")).toBeNull();

  fireEvent.click(screen.getByTestId("provider-preset-save"));
  await waitFor(() =>
    expect(client.saveProviderPreset).toHaveBeenCalledWith(
      "omp",
      {
        name: "chain",
        model: "gpt-6-astra",
        featureValues: {
          "modelFallback.default": ["tokencake-2/glm-5", "tokencake-2/deepseek-v4"],
        },
      },
      undefined,
      {},
    ),
  );
});

it("forgets a role's chain once its last fallback is removed", async () => {
  await ready(descriptor({ backend: "native" }), []);
  client.listProviderFeatures.mockResolvedValue(ompFallbackFeatures());
  client.saveProviderPreset.mockResolvedValue({ saved: "plain" });
  renderSection(
    <ProviderPresetsSection
      provider="omp"
      serverId="host-a"
      models={[{ provider: "omp", id: "gpt-6-astra", label: "gpt-6-astra" }]}
    />,
  );
  fireEvent.click(await screen.findByTestId("provider-presets-empty-create"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "plain" } });
  fireEvent.change(screen.getByTestId("provider-preset-model-options"), {
    target: { value: "gpt-6-astra" },
  });
  fireEvent.change(screen.getByTestId("preset-add-fallback-default"), {
    target: { value: "openai-codex/*" },
  });
  expect(screen.queryByTestId("preset-fallback-up-default-0")).toBeNull();

  fireEvent.click(screen.getByTestId("preset-fallback-remove-default-0"));
  fireEvent.click(screen.getByTestId("provider-preset-save"));

  await waitFor(() =>
    expect(client.saveProviderPreset).toHaveBeenCalledWith(
      "omp",
      { name: "plain", model: "gpt-6-astra", featureValues: {} },
      undefined,
      {},
    ),
  );
});

it("closes the editor without saving", async () => {
  await ready(descriptor(), [preset("team")]);
  renderSection(<ProviderPresetsSection provider="claude" serverId="host-a" />);
  await screen.findByText("team");
  fireEvent.click(screen.getByLabelText("settings.providers.presets.edit"));

  fireEvent.click(screen.getByText("common.actions.cancel"));

  expect(screen.queryByTestId("provider-preset-save")).toBeNull();
  expect(client.saveProviderPreset).not.toHaveBeenCalled();
});

it("shows a delete the host threw, and lets the user try again", async () => {
  await ready(descriptor(), [preset("team")]);
  client.deleteProviderPreset.mockRejectedValueOnce(new Error("Host went away"));
  renderSection(<ProviderPresetsSection provider="claude" serverId="host-a" />);
  await screen.findByText("team");

  fireEvent.click(screen.getByLabelText("settings.providers.presets.remove"));
  fireEvent.click(screen.getByTestId("provider-preset-confirm-delete"));

  await screen.findByText(/Host went away/);
  expect((screen.getByTestId("provider-preset-confirm-delete") as HTMLButtonElement).disabled).toBe(
    false,
  );
});
