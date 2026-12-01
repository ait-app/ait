/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentFeature } from "@ait/protocol/agent-types";
import type { ProviderPresetEntry } from "@ait/protocol/messages";
import type { ComposerAttachment } from "@/attachments/types";
import { flushDraftPersistStorage, useDraftStore } from "@/stores/draft-store";
import type { DraftModelPresetSelection } from "@/stores/draft-store/state";

const h = vi.hoisted(() => {
  const formState = {
    selectedServerId: "host-1" as string | null,
    selectedProvider: "codex",
    selectedMode: "auto",
    selectedModel: "gpt-5.4",
    selectedThinkingOptionId: "medium",
    workingDir: "/repo",
    isModelLoading: false,
    providerDefinitions: [],
    modeOptions: [],
    availableModels: [
      {
        provider: "codex",
        id: "gpt-5.4",
        label: "gpt-5.4",
        isDefault: true,
        defaultThinkingOptionId: "high",
        thinkingOptions: [
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
        ],
      },
    ],
    modelSelectorProviders: [{ id: "codex" }, { id: "claude" }] as { id: string }[],
    availableThinkingOptions: [],
    isAllModelsLoading: false,
    isProviderModelsRefreshing: false,
    setModeFromUser: vi.fn(),
    setModelFromUser: vi.fn(),
    setProviderAndModelFromUser: vi.fn(),
    setThinkingOptionFromUser: vi.fn(),
    applyModelPresetFromUser: vi.fn(),
    applyProfileFromUser: vi.fn(),
    refreshProviderModels: vi.fn(),
    refetchProviderModelsIfStale: vi.fn(),
    persistFormPreferences: vi.fn(async () => undefined),
  };
  const draftFeatures = {
    features: undefined as unknown,
    featureValues: undefined as Record<string, unknown> | undefined,
    setFeatureValue: vi.fn(),
    applyProfileFeatureValues: vi.fn(),
  };
  return {
    formState,
    draftFeatures,
    asyncStorage: new Map<string, string>(),
    isWeb: true,
    presetSnapshot: null as { presets: unknown[] } | null,
    supportsPresets: true,
    permissionDenied: false,
    providerPreferences: {} as Record<string, unknown>,
  };
});

vi.hoisted(() => {
  (globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;
});

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => h.asyncStorage.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      h.asyncStorage.set(key, value);
    },
    removeItem: async (key: string) => {
      h.asyncStorage.delete(key);
    },
  },
}));
vi.mock("@/attachments/service", () => ({ garbageCollectAttachments: async () => undefined }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => null,
  useHostRuntimeIsConnected: () => false,
  useHosts: () => [],
}));
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get isWeb() {
    return h.isWeb;
  },
}));
vi.mock("@/hooks/use-agent-form-state", () => ({ useAgentFormState: () => h.formState }));
vi.mock("@/hooks/use-draft-agent-features", () => ({
  useDraftAgentFeatures: () => h.draftFeatures,
}));
vi.mock("@/hooks/use-form-preferences", () => ({
  useFormPreferences: () => ({
    preferences: { providerPreferences: h.providerPreferences },
    isLoading: false,
    updatePreferences: vi.fn(),
  }),
}));
vi.mock("@/data/provider-presets", () => ({
  useProviderPresets: () => ({
    snapshot: h.presetSnapshot,
    isSupported: true,
    isLoading: false,
    error: null,
  }),
}));
vi.mock("@/agent-controls/preset-permission", () => ({
  usePresetPermissionDenied: () => h.permissionDenied,
}));
vi.mock("@/stores/session-store", () => {
  const state = () => ({
    sessions: {
      "host-1": {
        serverInfo: { features: { agentModelPresetSelection: h.supportsPresets } },
        queuedMessages: new Map(),
        agentStreamTail: new Map(),
        agentStreamHead: new Map(),
      },
    },
  });
  const useSessionStore = (selector: (value: ReturnType<typeof state>) => unknown): unknown =>
    selector(state());
  useSessionStore.getState = state;
  return { useSessionStore };
});

let useAgentInputDraft: typeof import("./input-draft").useAgentInputDraft;

const roleFeature: AgentFeature = {
  type: "select",
  id: "modelRole.worker",
  label: "Worker",
  value: null,
  options: [
    { id: "native", label: "Native", isDefault: true },
    { id: "fast", label: "Fast" },
  ],
};
const toggleFeature: AgentFeature = { type: "toggle", id: "fast", label: "Fast", value: false };

const storedPreset: ProviderPresetEntry = {
  name: "Work",
  source: "ait",
  model: "gpt-5.4",
  thinkingOptionId: "high",
  featureValues: { "modelRole.worker": "fast", "modelRole.default": "x", tools: "ignored" },
};

function draftPreset(
  overrides: Partial<DraftModelPresetSelection> = {},
): DraftModelPresetSelection {
  return {
    provider: "codex",
    cwd: "/repo",
    name: "Work",
    source: "ait",
    baseFeatureValues: { "modelRole.worker": "native" },
    baseThinkingOptionId: "medium",
    baseModelId: "gpt-5.4",
    ...overrides,
  };
}

const roots = new Set<Root>();

async function mountDraft(draftKey: string, options: { composer?: boolean } = {}) {
  let latest: ReturnType<typeof useAgentInputDraft> | null = null;
  function Probe() {
    latest = useAgentInputDraft({
      draftKey,
      ...(options.composer === false
        ? {}
        : {
            composer: { initialServerId: "host-1", isVisible: true, lockedWorkingDir: "/repo" },
          }),
    });
    return null;
  }
  const root = createRoot(document.getElementById("root")!);
  roots.add(root);
  await act(async () => {
    root.render(<Probe />);
  });
  return {
    get: () => latest!,
    rerender: async () => {
      await act(async () => {
        root.render(<Probe />);
      });
    },
  };
}

function saveDraft(
  draftKey: string,
  draft: { text?: string; modelPreset?: DraftModelPresetSelection } = {},
) {
  useDraftStore.getState().saveDraftInput({
    draftKey,
    draft: { text: draft.text ?? "", attachments: [], modelPreset: draft.modelPreset },
  });
}

beforeAll(async () => {
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    value: true,
    configurable: true,
    writable: true,
  });
  ({ useAgentInputDraft } = await import("./input-draft"));
});

beforeEach(() => {
  h.asyncStorage.clear();
  h.isWeb = true;
  h.presetSnapshot = null;
  h.supportsPresets = true;
  h.permissionDenied = false;
  h.providerPreferences = {};
  h.formState.selectedProvider = "codex";
  h.formState.selectedModel = "gpt-5.4";
  h.formState.selectedThinkingOptionId = "medium";
  h.formState.isModelLoading = false;
  h.draftFeatures.features = [roleFeature, toggleFeature];
  h.draftFeatures.featureValues = { "modelRole.worker": "native", fast: true };
  document.body.innerHTML = "<div id='root'></div>";
  useDraftStore.setState({
    drafts: {},
    createModalDraft: null,
    attachmentFocusRequestByDraftKey: {},
  });
});

afterEach(async () => {
  await act(async () => {
    for (const root of roots) root.unmount();
    roots.clear();
    await flushDraftPersistStorage();
  });
  vi.clearAllMocks();
});

describe("useAgentInputDraft stored preset restoration", () => {
  it("applies the stored preset snapshot once for the selected provider", async () => {
    h.presetSnapshot = { presets: [{ ...storedPreset, name: "Other" }, storedPreset] };
    saveDraft("draft:restore", { modelPreset: draftPreset() });

    const draft = await mountDraft("draft:restore");

    expect(h.formState.applyModelPresetFromUser).toHaveBeenCalledTimes(1);
    expect(h.formState.applyModelPresetFromUser).toHaveBeenCalledWith("codex", {
      modelId: "gpt-5.4",
      thinkingOptionId: "high",
      featureValues: { "modelRole.worker": "fast" },
    });
    expect(h.draftFeatures.applyProfileFeatureValues).toHaveBeenCalledWith(
      { fast: true, "modelRole.worker": "fast" },
      "codex",
    );
    // The persisted composer save must not overwrite the user's ordinary preferences.
    await draft.get().composerState?.persistFormPreferences();
    expect(h.formState.persistFormPreferences).not.toHaveBeenCalled();

    await draft.rerender();
    expect(h.formState.applyModelPresetFromUser).toHaveBeenCalledTimes(1);
  });

  it("switches to the preset's provider before resolving its features", async () => {
    h.presetSnapshot = { presets: [storedPreset] };
    saveDraft("draft:provider", { modelPreset: draftPreset({ provider: "claude" }) });

    await mountDraft("draft:provider");

    expect(h.formState.applyModelPresetFromUser).toHaveBeenCalledWith("claude", {
      modelId: "gpt-5.4",
      thinkingOptionId: "high",
      featureValues: { "modelRole.worker": "fast" },
    });
    expect(h.draftFeatures.applyProfileFeatureValues).not.toHaveBeenCalled();
  });

  it("waits while models load and ignores presets that are gone or unavailable", async () => {
    h.formState.isModelLoading = true;
    h.presetSnapshot = { presets: [storedPreset] };
    saveDraft("draft:loading", { modelPreset: draftPreset() });
    await mountDraft("draft:loading");
    expect(h.formState.applyModelPresetFromUser).not.toHaveBeenCalled();

    h.formState.isModelLoading = false;
    saveDraft("draft:missing", { modelPreset: draftPreset({ name: "Deleted" }) });
    await mountDraft("draft:missing");
    saveDraft("draft:unoffered", { modelPreset: draftPreset({ provider: "gemini" }) });
    await mountDraft("draft:unoffered");
    expect(h.formState.applyModelPresetFromUser).not.toHaveBeenCalled();
  });
});

describe("useAgentInputDraft preset selection", () => {
  it("records the current provider's baseline when a preset is chosen", async () => {
    h.draftFeatures.featureValues = { "modelRole.worker": "native", fast: true };
    const draft = await mountDraft("draft:choose");

    await act(async () => {
      draft
        .get()
        .composerState?.agentControls.onApplyModelPreset?.(
          "codex",
          { modelId: "gpt-5.4", thinkingOptionId: "high", featureValues: {} },
          storedPreset,
        );
    });

    expect(useDraftStore.getState().getDraftInput("draft:choose")?.modelPreset).toEqual({
      provider: "codex",
      cwd: "/repo",
      name: "Work",
      source: "ait",
      baseFeatureValues: { "modelRole.worker": "native" },
      baseModelId: "gpt-5.4",
      baseThinkingOptionId: "medium",
    });
    // Same-provider presets fill omitted roles with the provider defaults.
    expect(h.formState.applyModelPresetFromUser).toHaveBeenCalledWith("codex", {
      modelId: "gpt-5.4",
      thinkingOptionId: "high",
      featureValues: { "modelRole.worker": "native" },
    });
    expect(h.draftFeatures.applyProfileFeatureValues).toHaveBeenCalledWith(
      { fast: true, "modelRole.worker": "native" },
      "codex",
    );
    expect(draft.get().composerState?.modelPreset).toEqual({
      name: "Work",
      source: "ait",
      baseFeatureValues: { "modelRole.worker": "native" },
      baseThinkingOptionId: "medium",
    });
    expect(draft.get().composerState?.agentControls.selectedModelPreset?.name).toBe("Work");
  });

  it("takes another provider's baseline from saved preferences", async () => {
    h.providerPreferences = {
      claude: {
        model: "opus",
        thinkingByModel: { opus: "max" },
        featureValues: { "modelFallback.worker": "native", plan: true },
      },
    };
    const draft = await mountDraft("draft:other-provider");
    const configuration = { modelId: "opus", thinkingOptionId: null, featureValues: {} };

    await act(async () => {
      draft
        .get()
        .composerState?.agentControls.onApplyModelPreset?.("claude", configuration, storedPreset);
    });

    expect(useDraftStore.getState().getDraftInput("draft:other-provider")?.modelPreset).toEqual(
      expect.objectContaining({
        provider: "claude",
        baseFeatureValues: { "modelFallback.worker": "native" },
        baseModelId: "opus",
        baseThinkingOptionId: "max",
      }),
    );
    expect(h.formState.applyModelPresetFromUser).toHaveBeenCalledWith("claude", configuration);
    expect(h.draftFeatures.applyProfileFeatureValues).toHaveBeenCalledWith({}, "claude");
  });

  it("keeps the original baseline when switching between presets of one provider", async () => {
    saveDraft("draft:switch", {
      modelPreset: draftPreset({
        provider: "claude",
        baseFeatureValues: { "modelRole.worker": "first" },
        baseModelId: "sonnet",
        baseThinkingOptionId: null,
      }),
    });
    const draft = await mountDraft("draft:switch");

    await act(async () => {
      draft
        .get()
        .composerState?.agentControls.onApplyModelPreset?.(
          "claude",
          { modelId: "opus", thinkingOptionId: null, featureValues: {} },
          { ...storedPreset, name: "Second", source: "global" },
        );
    });

    expect(useDraftStore.getState().getDraftInput("draft:switch")?.modelPreset).toEqual(
      expect.objectContaining({
        name: "Second",
        source: "global",
        baseFeatureValues: { "modelRole.worker": "first" },
        baseModelId: "sonnet",
        baseThinkingOptionId: null,
      }),
    );
  });

  it("leaves the draft alone when the host cannot select presets", async () => {
    h.supportsPresets = false;
    const unsupported = await mountDraft("draft:unsupported");
    await act(async () => {
      unsupported
        .get()
        .composerState?.agentControls.onApplyModelPreset?.(
          "codex",
          { modelId: "gpt-5.4", thinkingOptionId: null, featureValues: {} },
          storedPreset,
        );
    });
    expect(useDraftStore.getState().getDraftInput("draft:unsupported")).toBeUndefined();

    h.supportsPresets = true;
    const sourceless = await mountDraft("draft:sourceless");
    await act(async () => {
      sourceless
        .get()
        .composerState?.agentControls.onApplyModelPreset?.(
          "codex",
          { modelId: "gpt-5.4", thinkingOptionId: null, featureValues: {} },
          { ...storedPreset, source: undefined },
        );
    });
    expect(useDraftStore.getState().getDraftInput("draft:sourceless")).toBeUndefined();
    expect(h.formState.applyModelPresetFromUser).not.toHaveBeenCalled();
  });

  it("marks a stored preset pending while permission is denied", async () => {
    h.permissionDenied = true;
    saveDraft("draft:denied", { text: "hello", modelPreset: draftPreset() });
    const draft = await mountDraft("draft:denied");
    const controls = draft.get().composerState?.agentControls;
    expect(controls?.selectedModelPreset).toBeNull();
    expect(controls?.modelPresetPending).toBe(true);
    expect(controls?.presetPermissionDenied).toBe(true);
  });

  it("applying an agent profile drops the preset but keeps the typed text", async () => {
    saveDraft("draft:profile", { text: "keep me", modelPreset: draftPreset() });
    const draft = await mountDraft("draft:profile");
    const profile = { featureValues: { plan: true } } as unknown as Parameters<
      NonNullable<
        NonNullable<ReturnType<typeof useAgentInputDraft>["composerState"]>["agentControls"]
      >["onApplyAgentProfile"]
    >[0];

    await act(async () => {
      draft.get().composerState?.agentControls.onApplyAgentProfile(profile);
    });

    expect(useDraftStore.getState().getDraftInput("draft:profile")).toEqual({
      text: "keep me",
      attachments: [],
    });
    expect(h.formState.applyProfileFromUser).toHaveBeenCalledWith(profile);
    expect(h.draftFeatures.applyProfileFeatureValues).toHaveBeenCalledWith({ plan: true });
  });
});

describe("useAgentInputDraft controls while a preset is active", () => {
  it("restores the baseline thinking only when returning to the baseline model", async () => {
    saveDraft("draft:model", { text: "t", modelPreset: draftPreset() });
    const draft = await mountDraft("draft:model");
    await act(async () => {
      draft.get().composerState?.agentControls.onSelectProviderAndModel("codex", "gpt-5.4");
    });
    expect(h.formState.setProviderAndModelFromUser).toHaveBeenLastCalledWith("codex", "gpt-5.4", {
      baselineThinking: "medium",
    });
    // Leaving the preset restores its ordinary role values.
    expect(h.draftFeatures.applyProfileFeatureValues).toHaveBeenCalledWith(
      { fast: true, "modelRole.worker": "native" },
      "codex",
    );
    expect(useDraftStore.getState().getDraftInput("draft:model")?.modelPreset).toBeUndefined();

    saveDraft("draft:model", { text: "t", modelPreset: draftPreset() });
    await draft.rerender();
    await act(async () => {
      draft.get().composerState?.agentControls.onSelectProviderAndModel("claude", "opus");
    });
    expect(h.formState.setProviderAndModelFromUser).toHaveBeenLastCalledWith("claude", "opus", {});

    await draft.rerender();
    h.draftFeatures.applyProfileFeatureValues.mockClear();
    await act(async () => {
      draft.get().composerState?.agentControls.onSelectProviderAndModel("claude", "opus");
      draft.get().composerState?.agentControls.onSelectModel("gpt-5.4");
    });
    expect(h.formState.setProviderAndModelFromUser).toHaveBeenLastCalledWith(
      "claude",
      "opus",
      undefined,
    );
    expect(h.formState.setModelFromUser).toHaveBeenLastCalledWith("gpt-5.4", undefined);
    expect(h.draftFeatures.applyProfileFeatureValues).not.toHaveBeenCalled();
  });

  it("locks thinking and preset-owned features but forwards other features", async () => {
    saveDraft("draft:locked", { text: "t", modelPreset: draftPreset() });
    const draft = await mountDraft("draft:locked");
    const controls = draft.get().composerState!.agentControls;

    controls.onSelectThinkingOption("high");
    controls.onSetFeature?.("modelRole.worker", "fast");
    controls.onSetFeature?.("fast", false);

    expect(h.formState.setThinkingOptionFromUser).not.toHaveBeenCalled();
    expect(h.draftFeatures.setFeatureValue).toHaveBeenCalledTimes(1);
    expect(h.draftFeatures.setFeatureValue).toHaveBeenCalledWith("fast", false);
  });

  it("forwards thinking and role changes when no preset is active", async () => {
    const draft = await mountDraft("draft:plain");
    const controls = draft.get().composerState!.agentControls;

    controls.onSelectThinkingOption("high");
    controls.onSetFeature?.("modelRole.worker", "fast");

    expect(h.formState.setThinkingOptionFromUser).toHaveBeenCalledWith("high");
    expect(h.draftFeatures.setFeatureValue).toHaveBeenCalledWith("modelRole.worker", "fast");
    await draft.get().composerState?.persistFormPreferences();
    expect(h.formState.persistFormPreferences).toHaveBeenCalledOnce();
  });
});

describe("useAgentInputDraft text and attachments", () => {
  it("abandons a draft whose attachments are removed and has no text", async () => {
    const draft = await mountDraft("draft:attachments", { composer: false });
    expect(draft.get().composerState).toBeNull();
    const attachment = {
      kind: "github_issue",
      item: {
        kind: "issue",
        number: 1,
        title: "Bug",
        url: "https://example.test/1",
        state: "open",
        body: "",
        labels: [],
      },
    } satisfies ComposerAttachment;

    await act(async () => {
      draft.get().setAttachments([attachment]);
    });
    expect(useDraftStore.getState().getDraftInput("draft:attachments")?.attachments).toEqual([
      attachment,
    ]);

    await act(async () => {
      draft.get().setAttachments((previous) => previous.slice(1));
    });
    expect(useDraftStore.getState().drafts["draft:attachments"]?.lifecycle).toBe("abandoned");
  });

  it("writes native edits straight to the draft store", async () => {
    h.isWeb = false;
    const draft = await mountDraft("draft:native", { composer: false });
    await act(async () => {
      draft.get().editText("typed on native");
    });
    expect(draft.get().textSource.getSnapshot()).toBe("typed on native");
  });

  it("flushes staged web edits when the page is hidden or closed", async () => {
    const draft = await mountDraft("draft:web", { composer: false });
    draft.get().editText("staged");
    expect(draft.get().textSource.getSnapshot()).toBe("");

    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    try {
      document.dispatchEvent(new Event("visibilitychange"));
      expect(draft.get().textSource.getSnapshot()).toBe("");

      visibility.mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      expect(draft.get().textSource.getSnapshot()).toBe("staged");
    } finally {
      visibility.mockRestore();
    }

    draft.get().editText("before pagehide");
    window.dispatchEvent(new Event("pagehide"));
    expect(draft.get().textSource.getSnapshot()).toBe("before pagehide");
  });
});
