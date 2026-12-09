import { describe, expect, it } from "vitest";
import type {
  ProviderSelectionModelRow,
  ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";
import {
  resolveDesktopFixedHeight,
  resolveInitialModelBrowserView,
  resolveModelBrowserAllView,
  resolveModelBrowserScrolling,
} from "./model-browser-view";

function provider(
  id: string,
  label: string,
  rows: ProviderSelectionModelRow[] = [],
): ProviderSelectorProvider {
  return {
    id,
    label,
    modelSelection: { kind: "models", rows },
  };
}

function modelRow(
  providerId: string,
  providerLabel: string,
  modelId: string,
  modelLabel: string,
): ProviderSelectionModelRow {
  return {
    favoriteKey: `${providerId}:${modelId}`,
    provider: providerId,
    providerLabel,
    modelId,
    modelLabel,
    description: modelId,
  };
}

describe("model browser scrolling", () => {
  it("participates in native compact bottom-sheet scrolling", () => {
    expect(resolveModelBrowserScrolling({ isNative: true, isCompact: true })).toBe("sheet");
  });

  it.each([
    { platform: "native wide", isNative: true, isCompact: false },
    { platform: "compact web", isNative: false, isCompact: true },
    { platform: "wide web", isNative: false, isCompact: false },
  ])("owns scrolling on $platform surfaces", ({ isNative, isCompact }) => {
    expect(resolveModelBrowserScrolling({ isNative, isCompact })).toBe("independent");
  });
});

describe("model browser initial view", () => {
  const codex = provider("codex", "Codex");
  const pi = provider("pi", "Pi");

  it("opens a sole provider directly", () => {
    expect(
      resolveInitialModelBrowserView({
        providers: [pi],
        selectedProvider: "",
        selectedModel: "",
        hasProfiles: false,
      }),
    ).toEqual({ kind: "provider", providerId: "pi", providerLabel: "Pi" });
  });

  it("opens the selected provider when there is one", () => {
    expect(
      resolveInitialModelBrowserView({
        providers: [codex, pi],
        selectedProvider: "pi",
        selectedModel: "pi-pro",
        hasProfiles: false,
      }),
    ).toEqual({ kind: "provider", providerId: "pi", providerLabel: "Pi" });
  });

  it.each([{ kind: "loading" } as const, { kind: "error", message: "Discovery failed" } as const])(
    "opens the provider list when the remembered provider is $kind",
    (modelSelection) => {
      expect(
        resolveInitialModelBrowserView({
          providers: [codex, { id: "omp", label: "OMP", modelSelection }],
          selectedProvider: "omp",
          selectedModel: "remembered-model",
          hasProfiles: false,
        }),
      ).toEqual({ kind: "all" });
    },
  );

  it("opens the root so pinned profiles are reachable", () => {
    expect(
      resolveInitialModelBrowserView({
        providers: [codex, pi],
        selectedProvider: "pi",
        selectedModel: "pi-pro",
        hasProfiles: true,
      }),
    ).toEqual({ kind: "all" });
  });

  it("opens a sole provider directly regardless of root content", () => {
    expect(
      resolveInitialModelBrowserView({
        providers: [pi],
        selectedProvider: "pi",
        selectedModel: "pi-pro",
        hasProfiles: true,
      }),
    ).toEqual({ kind: "provider", providerId: "pi", providerLabel: "Pi" });
  });

  it("falls back to the root when the selected provider is gone", () => {
    expect(
      resolveInitialModelBrowserView({
        providers: [codex, pi],
        selectedProvider: "gemini",
        selectedModel: "gemini-3",
        hasProfiles: false,
      }),
    ).toEqual({ kind: "all" });
  });
});

describe("model browser all view", () => {
  const claude = provider("claude", "Claude Code", [
    modelRow("claude", "Claude Code", "opus-5", "Opus 5"),
    modelRow("claude", "Claude Code", "sonnet-4.6", "Sonnet 4.6"),
  ]);
  const copilot = provider("copilot", "Copilot", [
    modelRow("copilot", "Copilot", "claude-opus-5", "Opus 5"),
  ]);
  const codex = provider("codex", "Codex", [modelRow("codex", "Codex", "gpt-5.4", "GPT-5.4")]);
  const providers = [claude, copilot, codex];

  it("browses providers while the query is empty", () => {
    expect(
      resolveModelBrowserAllView({ providers, normalizedQuery: "", isSearchFocused: false }),
    ).toEqual({
      kind: "browse",
    });
  });

  it("shows every searchable model as soon as empty search receives focus", () => {
    const view = resolveModelBrowserAllView({
      providers,
      normalizedQuery: "",
      isSearchFocused: true,
    });

    expect(view.kind).toBe("searchResults");
    expect(view.kind === "searchResults" ? view.rows.map((row) => row.favoriteKey) : []).toEqual([
      "claude:opus-5",
      "claude:sonnet-4.6",
      "copilot:claude-opus-5",
      "codex:gpt-5.4",
    ]);
  });

  it("ranks the same model label across every provider that offers it", () => {
    const view = resolveModelBrowserAllView({
      providers,
      normalizedQuery: "opus",
      isSearchFocused: true,
    });

    expect(view.kind).toBe("searchResults");
    expect(view.kind === "searchResults" ? view.rows.map((row) => row.favoriteKey) : []).toEqual([
      "claude:opus-5",
      "copilot:claude-opus-5",
    ]);
  });

  it("matches models by their provider label", () => {
    const view = resolveModelBrowserAllView({
      providers,
      normalizedQuery: "codex",
      isSearchFocused: true,
    });

    expect(view.kind === "searchResults" ? view.rows.map((row) => row.modelId) : []).toEqual([
      "gpt-5.4",
    ]);
  });

  it("reports no matches instead of falling back to the provider list", () => {
    expect(
      resolveModelBrowserAllView({
        providers,
        normalizedQuery: "zzzz",
        isSearchFocused: true,
      }),
    ).toEqual({ kind: "noSearchMatches" });
  });

  it("ignores providers that are still loading or errored", () => {
    const loading: ProviderSelectorProvider = {
      id: "opencode",
      label: "OpenCode",
      modelSelection: { kind: "loading" },
    };
    const failed: ProviderSelectorProvider = {
      id: "pi",
      label: "Pi",
      modelSelection: { kind: "error", message: "unavailable" },
    };

    expect(
      resolveModelBrowserAllView({
        providers: [loading, failed],
        normalizedQuery: "opus",
        isSearchFocused: true,
      }),
    ).toEqual({ kind: "noSearchMatches" });
  });
});

describe("model browser desktop height", () => {
  function manyModels(providerId: string, count: number): ProviderSelectionModelRow[] {
    return Array.from({ length: count }, (_, index) =>
      modelRow(providerId, providerId, `model-${index}`, `Model ${index}`),
    );
  }

  const providers = [
    provider("claude", "Claude", manyModels("claude", 4)),
    provider("codex", "Codex", manyModels("codex", 7)),
    provider("opencode", "OpenCode", manyModels("opencode", 28)),
  ];

  const browse = { kind: "all" } as const;
  const claude = { kind: "provider", providerId: "claude", providerLabel: "Claude" } as const;
  const profile = (providerId: string) => ({ provider: providerId });

  it("sizes the browse view to its provider rows, not the total model count", () => {
    // Search 50, list padding 36, two headings of 28, three rows of 36 and two separators.
    expect(
      resolveDesktopFixedHeight({ view: browse, providers, profileRows: [], isSearching: false }),
    ).toBe(252);
    expect(
      resolveDesktopFixedHeight({ view: browse, providers, profileRows: null, isSearching: false }),
    ).toBe(220);
  });

  it("grows the browse view with saved profiles up to the cap", () => {
    expect(
      resolveDesktopFixedHeight({
        view: browse,
        providers,
        profileRows: [profile("claude"), profile("codex")],
        isSearching: false,
      }),
    ).toBe(324);
    expect(
      resolveDesktopFixedHeight({
        view: browse,
        providers,
        profileRows: Array.from({ length: 10 }, () => profile("claude")),
        isSearching: false,
      }),
    ).toBe(400);
  });

  it("keeps the full-height frame while searching all models", () => {
    expect(
      resolveDesktopFixedHeight({ view: browse, providers, profileRows: [], isSearching: true }),
    ).toBe(400);
  });

  it("fits a provider view's title, search, heading and every model row", () => {
    // Title 32, search 50, list padding 36, the profiles heading 28 and four rows of 36.
    expect(
      resolveDesktopFixedHeight({ view: claude, providers, profileRows: [], isSearching: false }),
    ).toBe(290);
    expect(
      resolveDesktopFixedHeight({ view: claude, providers, profileRows: null, isSearching: false }),
    ).toBe(262);
  });

  it("counts only the viewed provider's profiles in a provider view", () => {
    expect(
      resolveDesktopFixedHeight({
        view: claude,
        providers,
        profileRows: [profile("claude"), profile("codex")],
        isSearching: false,
      }),
    ).toBe(326);
  });
});
