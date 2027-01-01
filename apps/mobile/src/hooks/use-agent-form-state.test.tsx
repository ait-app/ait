/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentModelDefinition, ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import type { FormPreferences } from "@/create-agent-preferences/preferences";
import type { FormPreferenceUpdate } from "@/create-agent-preferences/service";
import { useAgentFormState, type FormInitialValues } from "./use-agent-form-state";

const state = vi.hoisted(() => ({
  entries: undefined as unknown,
  snapshotLoading: false,
  snapshotRefreshing: false,
  snapshotArgs: [] as unknown[][],
  refresh: vi.fn(),
  refetchIfStale: vi.fn(),
  preferences: {} as unknown,
  preferencesLoading: false,
  updatePreferences: vi.fn(),
}));

vi.mock("./use-providers-snapshot", () => ({
  useProvidersSnapshot: (...args: unknown[]) => {
    state.snapshotArgs.push(args);
    return {
      entries: state.entries,
      isLoading: state.snapshotLoading,
      isRefreshing: state.snapshotRefreshing,
      refresh: state.refresh,
      refetchIfStale: state.refetchIfStale,
    };
  },
}));
vi.mock("./use-form-preferences", async () => {
  const preferences = await import("@/create-agent-preferences/preferences");
  return {
    mergeProviderPreferences: preferences.mergeProviderPreferences,
    useFormPreferences: () => ({
      preferences: state.preferences,
      isLoading: state.preferencesLoading,
      updatePreferences: state.updatePreferences,
    }),
  };
});

const CODEX_MODELS: AgentModelDefinition[] = [
  {
    provider: "codex",
    id: "gpt-5.3-codex",
    label: "gpt-5.3-codex",
    isDefault: true,
    defaultThinkingOptionId: "xhigh",
    thinkingOptions: [
      { id: "low", label: "low" },
      { id: "xhigh", label: "xhigh", isDefault: true },
    ],
  },
  {
    provider: "codex",
    id: "gpt-5.3-mini",
    label: "gpt-5.3-mini",
    aliases: ["mini"],
    defaultThinkingOptionId: "low",
    thinkingOptions: [
      { id: "low", label: "low", isDefault: true },
      { id: "medium", label: "medium" },
    ],
  },
];

const CLAUDE_MODELS: AgentModelDefinition[] = [
  { provider: "claude", id: "sonnet", label: "Sonnet", isDefault: true },
  { provider: "claude", id: "opus", label: "Opus" },
];

function codexEntry(overrides: Partial<ProviderSnapshotEntry> = {}): ProviderSnapshotEntry {
  return {
    provider: "codex",
    status: "ready",
    enabled: true,
    label: "Codex",
    defaultModeId: "auto",
    modes: [
      { id: "auto", label: "Auto" },
      { id: "full-access", label: "Full Access" },
    ],
    models: CODEX_MODELS,
    ...overrides,
  };
}

function claudeEntry(overrides: Partial<ProviderSnapshotEntry> = {}): ProviderSnapshotEntry {
  return {
    provider: "claude",
    status: "ready",
    enabled: true,
    label: "Claude",
    defaultModeId: "default",
    modes: [
      { id: "default", label: "Always Ask" },
      { id: "plan", label: "Plan Mode" },
    ],
    models: CLAUDE_MODELS,
    ...overrides,
  };
}

function setEntries(entries: ProviderSnapshotEntry[] | undefined): void {
  state.entries = entries;
}

function setPreferences(preferences: FormPreferences): void {
  state.preferences = preferences;
}

function currentPreferences(): FormPreferences {
  return state.preferences as FormPreferences;
}

interface Props {
  serverId?: string | null;
  workingDir?: string;
  initialValues?: FormInitialValues;
  isVisible?: boolean;
  isCreateFlow?: boolean;
}

function mount(props: Props = {}) {
  let latest = props;
  const view = renderHook(
    (current: Props) =>
      useAgentFormState({
        serverId: current.serverId === undefined ? "server-a" : current.serverId,
        workingDir: current.workingDir ?? "/repo",
        initialValues: current.initialValues,
        isVisible: current.isVisible,
        isCreateFlow: current.isCreateFlow,
      }),
    { initialProps: props },
  );
  return {
    result: view.result,
    unmount: view.unmount,
    /** Re-renders with new props, or with the same ones to pick up changed hook inputs. */
    rerender(next: Props = latest) {
      latest = next;
      view.rerender(next);
    },
  };
}

/** Lets the fire-and-forget preference writes settle and re-reads the stored preferences. */
async function settle(view: { rerender: () => void }): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
  act(() => view.rerender());
}

beforeEach(() => {
  setEntries([codexEntry(), claudeEntry()]);
  setPreferences({});
  state.snapshotLoading = false;
  state.snapshotRefreshing = false;
  state.preferencesLoading = false;
  state.snapshotArgs.length = 0;
  state.refresh.mockReset();
  state.refresh.mockResolvedValue(undefined);
  state.refetchIfStale.mockReset();
  state.updatePreferences.mockReset();
  state.updatePreferences.mockImplementation(async (update: FormPreferenceUpdate) => {
    const current = currentPreferences();
    const next = typeof update === "function" ? update(current) : { ...current, ...update };
    setPreferences(next);
    return next;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useAgentFormState resolution", () => {
  it("resolves the saved provider, model, mode and thinking level once inputs are ready", () => {
    setPreferences({
      provider: "codex",
      providerPreferences: {
        codex: {
          model: "mini",
          mode: "full-access",
          thinkingByModel: { "gpt-5.3-mini": "medium" },
        },
      },
    });
    const view = mount();

    expect(state.snapshotArgs[0]).toEqual(["server-a", { cwd: "/repo" }]);
    expect(view.result.current).toMatchObject({
      selectedServerId: "server-a",
      workingDir: "/repo",
      selectedProvider: "codex",
      selectedModel: "gpt-5.3-mini",
      selectedMode: "full-access",
      selectedThinkingOptionId: "medium",
      isModelLoading: false,
      isAllModelsLoading: false,
      isProviderModelsRefreshing: false,
    });
    expect(view.result.current.availableModels.map((model) => model.id)).toEqual([
      "gpt-5.3-codex",
      "gpt-5.3-mini",
    ]);
    expect(view.result.current.modeOptions.map((mode) => mode.id)).toEqual(["auto", "full-access"]);
    expect(view.result.current.availableThinkingOptions.map((option) => option.id)).toEqual([
      "low",
      "medium",
    ]);
    expect(view.result.current.providerDefinitions.map((definition) => definition.id)).toEqual([
      "codex",
      "claude",
    ]);
    expect(view.result.current.modelSelectorProviders.map((provider) => provider.id)).toEqual([
      "codex",
      "claude",
    ]);
  });

  it("prefers the values a caller passes in over saved preferences", () => {
    setPreferences({ provider: "codex", providerPreferences: { claude: { model: "sonnet" } } });
    const view = mount({ initialValues: { provider: "claude", model: "opus", modeId: "plan" } });

    expect(view.result.current.selectedProvider).toBe("claude");
    expect(view.result.current.selectedModel).toBe("opus");
    expect(view.result.current.selectedMode).toBe("plan");
    expect(view.result.current.selectedThinkingOptionId).toBe("");
    expect(view.result.current.availableThinkingOptions).toEqual([]);
  });

  it("keeps the form pending until preferences and the provider snapshot arrive", () => {
    state.preferencesLoading = true;
    setEntries(undefined);
    state.snapshotLoading = true;
    setPreferences({ provider: "codex" });
    const view = mount();

    expect(view.result.current.selectedProvider).toBeNull();
    expect(view.result.current.isModelLoading).toBe(true);
    expect(view.result.current.availableModels).toEqual([]);
    expect(view.result.current.modeOptions).toEqual([]);
    expect(view.result.current.providerDefinitions).toEqual([]);

    state.preferencesLoading = false;
    act(() => view.rerender());
    expect(view.result.current.selectedProvider).toBeNull();

    setEntries([codexEntry()]);
    state.snapshotLoading = false;
    act(() => view.rerender());
    expect(view.result.current.selectedProvider).toBe("codex");
    expect(view.result.current.selectedModel).toBe("");
    expect(view.result.current.selectedMode).toBe("auto");
    expect(view.result.current.isModelLoading).toBe(false);
  });

  it("does not resolve outside a visible create flow or without a host", () => {
    setPreferences({ provider: "codex" });

    const hidden = mount({ isVisible: false });
    expect(hidden.result.current.selectedProvider).toBeNull();
    expect(hidden.result.current.isModelLoading).toBe(true);
    hidden.unmount();

    const editing = mount({ isCreateFlow: false });
    expect(editing.result.current.selectedProvider).toBeNull();
    editing.unmount();

    const noHost = mount({ serverId: null });
    expect(noHost.result.current.selectedServerId).toBeNull();
    expect(noHost.result.current.selectedProvider).toBeNull();
  });

  it("re-resolves and forgets manual edits when the form is shown again", async () => {
    setPreferences({ provider: "codex" });
    const view = mount({ isVisible: true });
    act(() => view.result.current.setModeFromUser("full-access"));
    await settle(view);
    expect(view.result.current.selectedMode).toBe("full-access");

    setPreferences({ provider: "codex", providerPreferences: { codex: { mode: "auto" } } });
    act(() => view.rerender({ isVisible: false }));
    act(() => view.rerender({ isVisible: true }));

    expect(view.result.current.selectedMode).toBe("auto");
  });

  it("reports a provider that is still discovering its models as loading", () => {
    setPreferences({ provider: "codex" });
    setEntries([codexEntry({ status: "loading", models: undefined, modes: undefined })]);
    const view = mount();

    expect(view.result.current.selectedProvider).toBe("codex");
    expect(view.result.current.isModelLoading).toBe(true);
    expect(view.result.current.availableModels).toEqual([]);
    // No modes in the snapshot yet: the definition's (empty) catalog stands in.
    expect(view.result.current.modeOptions).toEqual([]);
  });

  it("passes snapshot refresh state through", () => {
    state.snapshotRefreshing = true;
    const view = mount();
    expect(view.result.current.isProviderModelsRefreshing).toBe(true);
  });
});

describe("useAgentFormState user edits", () => {
  it("keeps a Cloud model choice separate from local Codex mode and effort", async () => {
    const provider = "codex-cloud";
    const model = CODEX_MODELS[0]!.id;
    setEntries([
      codexEntry(),
      {
        provider,
        label: "CodexCloud",
        enabled: true,
        status: "ready",
        modes: [],
        models: [
          { provider, id: "default", label: "Cloud default", isDefault: true },
          { provider, id: model, label: model },
        ],
      },
    ]);
    setPreferences({
      provider: "codex",
      providerPreferences: {
        codex: { model, mode: "full-access", thinkingByModel: { [model]: "xhigh" } },
      },
    });
    const view = mount();
    expect(view.result.current).toMatchObject({
      selectedMode: "full-access",
      selectedThinkingOptionId: "xhigh",
    });
    act(() => view.result.current.setProviderAndModelFromUser(provider, model));
    await settle(view);
    expect(view.result.current).toMatchObject({
      selectedProvider: provider,
      selectedModel: model,
      selectedMode: "",
      selectedThinkingOptionId: "",
    });
    expect(currentPreferences().providerPreferences?.[provider]).toEqual({ model });
    act(() => view.result.current.setModelFromUser("default"));
    expect(view.result.current.selectedModel).toBe("default");
  });

  it("switches provider and model, adopting that provider's default mode", async () => {
    setPreferences({ provider: "codex" });
    const view = mount();

    act(() => view.result.current.setProviderAndModelFromUser("claude", "opus"));
    expect(view.result.current.selectedProvider).toBe("claude");
    expect(view.result.current.selectedModel).toBe("opus");
    expect(view.result.current.selectedMode).toBe("default");

    await settle(view);
    expect(currentPreferences().providerPreferences?.claude).toEqual({ model: "opus" });
    expect(view.result.current.selectedProvider).toBe("claude");
  });

  it("falls back to the provider's default model when none is named", async () => {
    setPreferences({ provider: "claude" });
    const view = mount();

    act(() => view.result.current.setProviderAndModelFromUser("codex", "  "));
    expect(view.result.current.selectedModel).toBe("gpt-5.3-codex");
    expect(view.result.current.selectedThinkingOptionId).toBe("xhigh");

    await settle(view);
    expect(currentPreferences().providerPreferences?.codex).toEqual({ model: "gpt-5.3-codex" });
  });

  it("restores the baseline thinking level when a model choice exits a preset", () => {
    setPreferences({ provider: "codex" });
    const view = mount();

    act(() =>
      view.result.current.setProviderAndModelFromUser("codex", "gpt-5.3-mini", {
        baselineThinking: "medium",
      }),
    );
    expect(view.result.current.selectedModel).toBe("gpt-5.3-mini");
    expect(view.result.current.selectedThinkingOptionId).toBe("medium");

    act(() => view.result.current.setModelFromUser("gpt-5.3-codex", { baselineThinking: "low" }));
    expect(view.result.current.selectedModel).toBe("gpt-5.3-codex");
    expect(view.result.current.selectedThinkingOptionId).toBe("low");
  });

  it("refuses a provider that is not ready to be selected", () => {
    setPreferences({ provider: "codex" });
    setEntries([
      codexEntry(),
      claudeEntry({ status: "error", error: "not installed", models: undefined }),
    ]);
    const view = mount();

    act(() => view.result.current.setProviderAndModelFromUser("claude", "opus"));
    act(() =>
      view.result.current.applyModelPresetFromUser("claude", {
        modelId: "opus",
        thinkingOptionId: null,
        featureValues: {},
      }),
    );
    act(() =>
      view.result.current.applyProfileFromUser({
        provider: "claude",
        modelId: "opus",
        modeId: "plan",
        thinkingOptionId: "",
        featureValues: {},
      }),
    );

    expect(view.result.current.selectedProvider).toBe("codex");
    expect(state.updatePreferences).not.toHaveBeenCalled();
  });

  it("changes the model within the provider and remembers it", async () => {
    setPreferences({
      provider: "codex",
      providerPreferences: { codex: { thinkingByModel: { "gpt-5.3-mini": "medium" } } },
    });
    const view = mount();
    expect(view.result.current.selectedModel).toBe("");

    act(() => view.result.current.setModelFromUser("mini"));
    expect(view.result.current.selectedModel).toBe("gpt-5.3-mini");
    expect(view.result.current.selectedThinkingOptionId).toBe("medium");

    await settle(view);
    expect(currentPreferences().providerPreferences?.codex).toEqual({
      model: "mini",
      thinkingByModel: { "gpt-5.3-mini": "medium" },
    });
  });

  it("remembers mode and thinking choices per provider and model", async () => {
    setPreferences({ provider: "codex", providerPreferences: { codex: { model: "mini" } } });
    const view = mount();

    act(() => view.result.current.setModeFromUser("full-access"));
    await settle(view);
    act(() => view.result.current.setThinkingOptionFromUser("medium"));
    await settle(view);

    expect(view.result.current.selectedMode).toBe("full-access");
    expect(view.result.current.selectedThinkingOptionId).toBe("medium");
    expect(currentPreferences().providerPreferences?.codex).toEqual({
      model: "mini",
      mode: "full-access",
      thinkingByModel: { "gpt-5.3-mini": "medium" },
    });
  });

  it("changes the form but saves nothing while no provider is selected", () => {
    setEntries([]);
    const view = mount();

    act(() => view.result.current.setModeFromUser("plan"));
    act(() => view.result.current.setModelFromUser("opus"));
    act(() => view.result.current.setThinkingOptionFromUser("high"));

    expect(view.result.current.selectedProvider).toBeNull();
    expect(view.result.current.selectedMode).toBe("plan");
    expect(view.result.current.selectedThinkingOptionId).toBe("high");
    expect(state.updatePreferences).not.toHaveBeenCalled();
  });

  it("applies a model preset without touching saved preferences", () => {
    setPreferences({ provider: "codex" });
    const view = mount();

    act(() =>
      view.result.current.applyModelPresetFromUser("claude", {
        modelId: "opus",
        thinkingOptionId: null,
        featureValues: {},
      }),
    );

    expect(view.result.current.selectedProvider).toBe("claude");
    expect(view.result.current.selectedModel).toBe("opus");
    expect(view.result.current.selectedMode).toBe("default");
    expect(state.updatePreferences).not.toHaveBeenCalled();

    act(() =>
      view.result.current.applyModelPresetFromUser("codex", {
        modelId: "mini",
        thinkingOptionId: "medium",
        featureValues: {},
      }),
    );
    expect(view.result.current.selectedModel).toBe("gpt-5.3-mini");
    expect(view.result.current.selectedThinkingOptionId).toBe("medium");
    expect(view.result.current.selectedMode).toBe("auto");
  });

  it("applies a profile and saves the configuration it resolves to", async () => {
    setPreferences({
      provider: "codex",
      providerPreferences: { codex: { mode: "retired-mode" } },
    });
    const view = mount();

    act(() =>
      view.result.current.applyProfileFromUser({
        provider: "claude",
        modelId: "opus",
        modeId: "plan",
        thinkingOptionId: "",
        featureValues: { fastMode: true },
      }),
    );
    expect(view.result.current).toMatchObject({
      selectedProvider: "claude",
      selectedModel: "opus",
      selectedMode: "plan",
    });

    await settle(view);
    expect(currentPreferences().providerPreferences).toEqual({
      // The previous provider's saved mode no longer exists there, so it is dropped.
      codex: {},
      claude: { model: "opus", mode: "plan", featureValues: { fastMode: true } },
    });
  });

  it("keeps the profile on screen and warns when saving it fails", async () => {
    setPreferences({ provider: "codex" });
    const failure = new Error("disk full");
    state.updatePreferences.mockRejectedValue(failure);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const view = mount();

    act(() =>
      view.result.current.applyProfileFromUser({
        provider: "codex",
        modelId: "",
        modeId: "",
        thinkingOptionId: "low",
        featureValues: {},
      }),
    );
    await settle(view);

    expect(view.result.current).toMatchObject({
      selectedProvider: "codex",
      selectedModel: "gpt-5.3-codex",
      selectedMode: "auto",
      selectedThinkingOptionId: "low",
    });
    expect(warn).toHaveBeenCalledWith(
      "[useAgentFormState] persist profile preference failed",
      failure,
    );
  });

  it("honours a choice whose write is still in flight when the user returns to that model", async () => {
    setPreferences({ provider: "codex" });
    const pending = Promise.withResolvers<FormPreferences>();
    state.updatePreferences.mockReturnValue(pending.promise);
    const view = mount();

    act(() => view.result.current.setModelFromUser("gpt-5.3-mini"));
    expect(view.result.current.selectedThinkingOptionId).toBe("low");
    act(() => view.result.current.setThinkingOptionFromUser("medium"));
    act(() => view.result.current.setModelFromUser("gpt-5.3-codex"));
    expect(view.result.current.selectedThinkingOptionId).toBe("xhigh");

    // Nothing has been persisted yet, but the user already chose medium for mini.
    act(() => view.result.current.setModelFromUser("gpt-5.3-mini"));
    expect(view.result.current.selectedThinkingOptionId).toBe("medium");
    expect(currentPreferences()).toEqual({ provider: "codex" });

    pending.resolve({ provider: "codex" });
    await settle(view);
  });
});

describe("useAgentFormState persistence and refresh", () => {
  it("saves the whole selection on request", async () => {
    setPreferences({ provider: "codex" });
    const view = mount({ initialValues: { model: "mini", thinkingOptionId: "medium" } });

    await act(async () => {
      await view.result.current.persistFormPreferences();
    });

    expect(currentPreferences().providerPreferences?.codex).toEqual({
      model: "gpt-5.3-mini",
      mode: "auto",
      thinkingByModel: { "gpt-5.3-mini": "medium" },
    });
  });

  it("has nothing to save before a provider is chosen", async () => {
    setEntries([]);
    const view = mount();

    await act(async () => {
      await view.result.current.persistFormPreferences();
    });

    expect(state.updatePreferences).not.toHaveBeenCalled();
  });

  it("rejects when the selection cannot be saved and forgets the failed write", async () => {
    setPreferences({ provider: "codex" });
    state.updatePreferences.mockRejectedValueOnce(new Error("disk full"));
    const view = mount({ initialValues: { model: "mini", thinkingOptionId: "medium" } });

    await expect(view.result.current.persistFormPreferences()).rejects.toThrow("disk full");
    expect(currentPreferences()).toEqual({ provider: "codex" });

    // Medium for mini never reached storage, so coming back to mini starts from its default.
    act(() => view.result.current.setModelFromUser("gpt-5.3-codex"));
    act(() => view.result.current.setModelFromUser("gpt-5.3-mini"));
    expect(view.result.current.selectedThinkingOptionId).toBe("low");
    await settle(view);
  });

  it("refreshes one provider or all of them", () => {
    setPreferences({ provider: "codex" });
    const view = mount();

    view.result.current.refreshProviderModels("claude");
    view.result.current.refreshProviderModels();
    view.result.current.refetchProviderModelsIfStale();

    expect(state.refresh.mock.calls).toEqual([[["claude"]], [undefined]]);
    expect(state.refetchIfStale).toHaveBeenCalledWith("codex");
  });
});
