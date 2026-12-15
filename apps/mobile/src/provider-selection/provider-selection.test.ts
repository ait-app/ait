import { describe, expect, it } from "vitest";
import type { AgentModelDefinition, ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import type { AgentProviderDefinition } from "@ait/protocol/provider-manifest";
import { i18n } from "@/i18n/i18next";
import {
  buildProviderQualifiedDescription,
  buildProviderSelectorProviders,
  buildSelectableProviderSelectorProviders,
  filterAndRankModelRows,
  resolveSelectedModelLabel,
  resolveAgentCreationReadiness,
  type ProviderSelectionModelRow,
} from "./provider-selection";

describe("combined model selector data", () => {
  const codexModel: AgentModelDefinition = {
    provider: "codex",
    id: "gpt-5.4",
    label: "GPT-5.4",
  };

  function snapshotEntry(
    overrides: Partial<ProviderSnapshotEntry> & Pick<ProviderSnapshotEntry, "provider">,
  ): ProviderSnapshotEntry {
    return {
      ...overrides,
      provider: overrides.provider,
      status: overrides.status ?? "ready",
      enabled: overrides.enabled ?? true,
      label: overrides.label ?? overrides.provider,
      description: overrides.description ?? `${overrides.provider} provider`,
      defaultModeId: overrides.defaultModeId ?? "default",
      modes: overrides.modes ?? [],
      models: overrides.models ?? [codexModel],
    };
  }

  it("builds selector providers from ready enabled snapshot entries", () => {
    expect(
      buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "codex",
          label: "Codex",
          models: [codexModel],
        }),
      ]),
    ).toEqual([
      {
        id: "codex",
        label: "Codex",
        modelDefinitions: [codexModel],
        modelSelection: {
          kind: "models",
          rows: [
            {
              favoriteKey: "codex:gpt-5.4",
              provider: "codex",
              providerLabel: "Codex",
              modelId: "gpt-5.4",
              modelLabel: "GPT-5.4",
              description: "gpt-5.4",
              isDefault: undefined,
            },
          ],
        },
      },
    ]);
  });

  it("keeps AIT Agent binding ids out of the displayed model description", () => {
    const model = {
      provider: "ait-agent",
      id: "local-binding",
      label: "A · B · gpt-5.4",
      metadata: { connectionId: "a", connectionName: "A · B", remoteModelId: "gpt-5.4" },
    };
    const [provider] = buildSelectableProviderSelectorProviders([
      snapshotEntry({ provider: model.provider, models: [model] }),
    ]);
    expect(provider?.modelSelection).toMatchObject({
      kind: "models",
      rows: [
        {
          modelId: model.id,
          modelLabel: model.label,
          description: undefined,
          connection: { id: "a", name: "A · B", remoteModelId: "gpt-5.4" },
        },
      ],
    });
  });

  it("hides compatibility-only model entries from new clients", () => {
    const compatibilityModel: AgentModelDefinition = {
      ...codexModel,
      id: "gpt-5.4-legacy",
      label: "GPT-5.4 legacy",
      isSelectable: false,
    };

    const [provider] = buildSelectableProviderSelectorProviders([
      snapshotEntry({ provider: "codex", models: [codexModel, compatibilityModel] }),
    ]);

    expect(provider?.modelSelection).toMatchObject({
      kind: "models",
      rows: [{ modelId: "gpt-5.4" }],
    });
  });

  it("synthesizes a default model row for ready enabled providers without explicit models", () => {
    expect(
      buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "codewhale",
          label: "CodeWhale",
          models: [],
        }),
      ]),
    ).toEqual([
      {
        id: "codewhale",
        label: "CodeWhale",
        modelDefinitions: [],
        modelSelection: {
          kind: "models",
          rows: [
            {
              favoriteKey: "codewhale:",
              provider: "codewhale",
              providerLabel: "CodeWhale",
              modelId: "",
              modelLabel: "Default",
              description: undefined,
              isDefault: true,
            },
          ],
        },
      },
    ]);
  });

  it("excludes disabled providers from selector data", () => {
    expect(
      buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "codewhale",
          label: "CodeWhale",
          enabled: false,
          models: [],
        }),
      ]),
    ).toEqual([]);
  });

  it("hides unavailable providers while preserving loading and discovery errors", () => {
    expect(
      buildSelectableProviderSelectorProviders([
        snapshotEntry({ provider: "loading-provider", status: "loading", models: [] }),
        snapshotEntry({
          provider: "error-provider",
          status: "error",
          error: "boom",
          models: [],
        }),
        snapshotEntry({
          provider: "unavailable-provider",
          status: "unavailable",
          error: "Provider executable is unavailable",
          models: [],
        }),
      ]),
    ).toEqual([
      {
        id: "loading-provider",
        label: "loading-provider",
        modelDefinitions: [],
        modelSelection: { kind: "loading" },
      },
      {
        id: "error-provider",
        label: "error-provider",
        modelDefinitions: [],
        modelSelection: { kind: "error", message: "boom" },
      },
    ]);
  });

  it.each(["error", "unavailable"] as const)(
    "keeps cached models selectable and exposes the %s failure",
    (status) => {
      const [provider] = buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "codex",
          status,
          error: "Discovery failed",
          models: [codexModel],
        }),
      ]);
      expect(provider?.modelSelection).toMatchObject({
        kind: "models",
        error: "Discovery failed",
        rows: [{ modelId: codexModel.id }],
      });
      expect(
        resolveSelectedModelLabel({
          providers: provider ? [provider] : [],
          selectedProvider: "codex",
          selectedModel: codexModel.id,
          isLoading: false,
        }),
      ).toBe(codexModel.label);
    },
  );

  it("builds selector providers from an already-curated provider list", () => {
    const providerDefinitions: AgentProviderDefinition[] = [
      {
        id: "codex",
        label: "Codex",
        description: "Codex provider",
        defaultModeId: "auto",
        modes: [],
      },
    ];

    expect(
      buildProviderSelectorProviders({
        providerDefinitions,
        modelsByProvider: new Map([["codex", [codexModel]]]),
      }),
    ).toEqual([
      {
        id: "codex",
        label: "Codex",
        modelDefinitions: [codexModel],
        modelSelection: {
          kind: "models",
          rows: [
            expect.objectContaining({
              provider: "codex",
              providerLabel: "Codex",
              modelId: "gpt-5.4",
              modelLabel: "GPT-5.4",
            }),
          ],
        },
      },
    ]);
  });

  it("matches across label, provider, and description with multi-token fuzzy search", () => {
    const row = {
      favoriteKey: "opencode:opencode-zen/kimi-k2.5",
      provider: "opencode",
      providerLabel: "OpenCode",
      modelId: "opencode-zen/kimi-k2.5",
      modelLabel: "Kimi K2.5",
      description: "OpenCode Zen - kimi",
    };

    expect(filterAndRankModelRows([row], "kimi zen")).toEqual([row]);
    expect(filterAndRankModelRows([row], "zen kimi")).toEqual([row]);
    expect(filterAndRankModelRows([row], "k2.5 zen")).toEqual([row]);
    expect(filterAndRankModelRows([row], "kimi gemini")).toEqual([]);
  });

  it("ranks model search results by fuzzy match quality", () => {
    const rows = [
      {
        favoriteKey: "openai:gpt-4.1",
        provider: "openai",
        providerLabel: "OpenAI",
        modelId: "gpt-4.1",
        modelLabel: "GPT-4.1",
      },
      {
        favoriteKey: "openai:gpt-5.4",
        provider: "openai",
        providerLabel: "OpenAI",
        modelId: "gpt-5.4",
        modelLabel: "GPT-5.4",
      },
      {
        favoriteKey: "google:gemini",
        provider: "google",
        providerLabel: "Google",
        modelId: "gemini",
        modelLabel: "Gemini",
      },
    ];

    expect(filterAndRankModelRows(rows, "gpt54").map((row) => row.modelId)).toEqual(["gpt-5.4"]);
  });

  it("names the provider first when a model row is shown outside its provider", () => {
    const row = {
      favoriteKey: "copilot:claude-opus-5",
      provider: "copilot",
      providerLabel: "Copilot",
      modelId: "claude-opus-5",
      modelLabel: "Opus 5",
      description: "claude-opus-5",
    };

    expect(buildProviderQualifiedDescription(row)).toBe("Copilot · claude-opus-5");
    expect(buildProviderQualifiedDescription({ ...row, description: undefined })).toBe("Copilot");
  });

  it("resolves selected labels from explicit provider model-selection state", () => {
    const providers = buildSelectableProviderSelectorProviders([
      snapshotEntry({
        provider: "codex",
        label: "Codex",
        models: [codexModel],
      }),
      snapshotEntry({
        provider: "codewhale",
        label: "CodeWhale",
        models: [],
      }),
    ]);

    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "codex",
        selectedModel: "gpt-5.4",
        isLoading: false,
      }),
    ).toBe("GPT-5.4");
    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "codewhale",
        selectedModel: "",
        isLoading: false,
      }),
    ).toBe("Default");
  });

  it("offers model selection before the provider catalog has loaded", () => {
    expect(
      resolveSelectedModelLabel({
        providers: [],
        selectedProvider: "",
        selectedModel: "",
        isLoading: true,
      }),
    ).toBe("Select model");
    expect(
      resolveSelectedModelLabel({
        providers: [],
        selectedProvider: "",
        selectedModel: "",
        isLoading: false,
      }),
    ).toBe("Select model");
  });

  it("keeps a remembered model visible while its provider loads", () => {
    const providers = buildSelectableProviderSelectorProviders([
      snapshotEntry({ provider: "omp", status: "loading", models: [] }),
      snapshotEntry({ provider: "codex", models: [codexModel] }),
    ]);

    expect(providers[0].modelSelection).toEqual({ kind: "loading" });
    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "omp",
        selectedModel: "remembered-model",
        isLoading: true,
      }),
    ).toBe("remembered-model");
    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "codex",
        selectedModel: codexModel.id,
        isLoading: true,
      }),
    ).toBe(codexModel.label);
  });

  it("keeps a stored selected model visible when current snapshot rows no longer offer it", () => {
    const providers = buildSelectableProviderSelectorProviders([
      snapshotEntry({
        provider: "codex",
        label: "Codex",
        models: [{ provider: "codex", id: "gpt-5.4", label: "GPT-5.4", isDefault: true }],
      }),
    ]);

    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "codex",
        selectedModel: "gpt-5.3",
        isLoading: false,
      }),
    ).toBe("gpt-5.3");
  });

  it("keeps provider snapshot errors visible in the selected trigger label", () => {
    const providers = buildSelectableProviderSelectorProviders([
      snapshotEntry({
        provider: "opencode",
        label: "OpenCode",
        status: "error",
        error: "OpenCode app.agents timed out after 10s",
        models: [],
      }),
    ]);

    expect(
      resolveSelectedModelLabel({
        providers,
        selectedProvider: "opencode",
        selectedModel: "",
        isLoading: false,
      }),
    ).toBe("Error");
  });

  it("returns observable Agent creation readiness reasons", () => {
    expect(
      resolveAgentCreationReadiness({
        providerCount: 1,
        selection: {
          provider: "codex",
          modelId: "",
          availableModels: [codexModel],
          isModelLoading: false,
        },
        autoSubmitConfig: null,
        workspaceDirectory: "/repo",
        hasClient: true,
      }),
    ).toEqual({
      ok: false,
      reason: "No model is available for the selected provider",
    });

    expect(
      resolveAgentCreationReadiness({
        providerCount: 1,
        selection: {
          provider: "codewhale",
          modelId: "",
          availableModels: [],
          isModelLoading: false,
        },
        autoSubmitConfig: null,
        workspaceDirectory: "/repo",
        hasClient: true,
      }),
    ).toEqual({ ok: true });
  });

  it("uses the active app language for utility labels", async () => {
    await i18n.changeLanguage("zh-CN");
    try {
      const providers = buildSelectableProviderSelectorProviders([
        snapshotEntry({
          provider: "deepseek-tui",
          label: "DeepSeek TUI",
          models: [],
        }),
        snapshotEntry({
          provider: "error-provider",
          status: "error",
          models: [],
        }),
      ]);

      expect(getAllModelLabels(providers)).toContain("默认");
      expect(providers[1]?.modelSelection).toEqual({
        kind: "error",
        message: "未知错误",
      });
      expect(
        resolveAgentCreationReadiness({
          providerCount: 1,
          selection: {
            provider: "codex",
            modelId: "gpt-5.4",
            availableModels: [codexModel],
            isModelLoading: false,
          },
          autoSubmitConfig: null,
          workspaceDirectory: null,
          hasClient: true,
        }),
      ).toEqual({
        ok: false,
        reason: "工作区目录未找到",
      });
    } finally {
      await i18n.changeLanguage("en");
    }
  });
});

function getAllModelLabels(providers: ReturnType<typeof buildSelectableProviderSelectorProviders>) {
  return providers.flatMap((provider) =>
    provider.modelSelection.kind === "models"
      ? provider.modelSelection.rows.map((row) => row.modelLabel)
      : [],
  );
}

describe("agent creation readiness reasons", () => {
  const ready = {
    providerCount: 1,
    selection: {
      provider: "codex",
      modelId: "gpt",
      availableModels: [{}],
      isModelLoading: false,
    },
    autoSubmitConfig: null,
    workspaceDirectory: "/repo",
    hasClient: true,
  };

  it.each([
    ["no providers", { providerCount: 0 }, "providerSelection.readiness.noProviders"],
    [
      "no provider chosen",
      { selection: { ...ready.selection, provider: null } },
      "providerSelection.selectModel",
    ],
    [
      "model defaults still loading",
      { selection: { ...ready.selection, isModelLoading: true } },
      "providerSelection.readiness.modelDefaultsLoading",
    ],
    ["a disconnected host", { hasClient: false }, "providerSelection.readiness.hostDisconnected"],
  ])("blocks creation with %s", (_label, patch, reasonKey) => {
    expect(resolveAgentCreationReadiness({ ...ready, ...patch })).toEqual({
      ok: false,
      reason: i18n.t(reasonKey),
    });
  });

  it("is ready once every prerequisite holds", () => {
    expect(resolveAgentCreationReadiness(ready)).toEqual({ ok: true });
  });
});

describe("model labels and ranking edge cases", () => {
  it("names a selection whose provider is not listed by its model or provider id", () => {
    const base = { providers: [], isLoading: false };
    expect(
      resolveSelectedModelLabel({ ...base, selectedProvider: "gone", selectedModel: " m-1 " }),
    ).toBe("m-1");
    expect(
      resolveSelectedModelLabel({ ...base, selectedProvider: "gone", selectedModel: "" }),
    ).toBe("gone");
  });

  it("orders equally scored rows by model label", () => {
    const row = (modelLabel: string): ProviderSelectionModelRow => ({
      favoriteKey: `codex:${modelLabel}`,
      provider: "codex",
      providerLabel: "Codex",
      modelId: modelLabel.toLowerCase(),
      modelLabel,
      isDefault: false,
    });
    const rows = [row("Mini B"), row("Mini A")];
    expect(filterAndRankModelRows(rows, "mini").map((entry) => entry.modelLabel)).toEqual([
      "Mini A",
      "Mini B",
    ]);
  });
});
