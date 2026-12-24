// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";
import { useProviderSettingsStore } from "@/stores/provider-settings-store";
import { ModelBrowser, type ModelBrowserState, useModelBrowser } from "./model-browser";

vi.mock("@/data/provider-presets", () => ({
  useProviderPresets: () => ({ isSupported: true, error: null, snapshot: { presets: [] } }),
  useProviderPresetFeatures: () => ({ data: [] }),
}));
vi.mock("@/agent-controls/preset-context", () => ({
  useAgentPresetContext: () => ({ data: undefined, error: null }),
}));
const shownModels = vi.hoisted(() => ({ byProvider: {} as Record<string, string[]> }));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: {
      providers: Object.fromEntries(
        Object.entries(shownModels.byProvider).map(([id, models]) => [id, { shownModels: models }]),
      ),
    },
  }),
}));
vi.mock("@/lib/overlay-root", () => ({ useCurrentOverlayLayer: () => 4 }));
vi.mock("@/agent-profiles", () => ({ AgentProfileGlyph: () => null }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/components/provider-icons", () => ({ getProviderIcon: () => () => null }));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: ReactNode }) => children,
  TooltipContent: ({ children }: { children: ReactNode }) => (
    <span data-testid="tooltip">{children}</span>
  ),
}));
vi.mock("@/components/ui/scroll-view", async () => {
  const native = await import("react-native");
  return { FlatList: native.FlatList, ScrollView: native.ScrollView };
});
vi.mock("react-native-gesture-handler", () => {
  const gesture: unknown = new Proxy({}, { get: () => () => gesture });
  return {
    Gesture: { Native: () => gesture, Tap: () => gesture },
    GestureDetector: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key,
  }),
}));

function modelsProvider(id: string, label: string, models: string[]): ProviderSelectorProvider {
  return {
    id,
    label,
    modelDefinitions: models.map((model) => ({ provider: id, id: model, label: model })),
    modelSelection: {
      kind: "models",
      rows: models.map((model) => ({
        favoriteKey: `${id}:${model}`,
        provider: id,
        providerLabel: label,
        modelId: model,
        modelLabel: model,
      })),
    },
  };
}

const providers: ProviderSelectorProvider[] = [
  modelsProvider("omp", "OMP", ["large", "fast"]),
  modelsProvider("codex", "Codex", ["gpt-5"]),
];

function browserState(overrides: Partial<ModelBrowserState> = {}): ModelBrowserState {
  return {
    serverId: "host",
    providers,
    isLoading: false,
    selectedProvider: "omp",
    selectedModel: "large",
    profiles: null,
    view: { kind: "all" },
    searchQuery: "",
    isSearchFocused: false,
    header: { title: "Models" },
    selectedModelLabel: "large",
    triggerLabel: "large",
    desktopFixedHeight: 400,
    isProviderView: false,
    prepareToOpen: vi.fn(),
    showAll: vi.fn(),
    reset: vi.fn(),
    drillDown: vi.fn(),
    ...overrides,
  };
}

const providerView = (providerId: string, providerLabel: string) =>
  ({ kind: "provider", providerId, providerLabel }) as const;

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  shownModels.byProvider = {};
});

describe("ModelBrowser across all providers", () => {
  it("drills into a provider and asks for a fresh model list on the way", () => {
    const state = browserState();
    const onRetryProvider = vi.fn();
    render(<ModelBrowser state={state} onSelect={vi.fn()} onRetryProvider={onRetryProvider} />);

    fireEvent.click(screen.getByTestId("model-provider-codex"));
    expect(state.drillDown).toHaveBeenCalledWith("codex", "Codex");
    expect(onRetryProvider).toHaveBeenCalledWith("codex");
  });

  it("lists the matching models of every provider while searching and selects one", () => {
    const onSelect = vi.fn();
    render(<ModelBrowser state={browserState({ searchQuery: "gpt" })} onSelect={onSelect} />);

    expect(screen.queryByTestId("model-provider-omp")).toBeNull();
    expect(screen.queryByTestId("model-row-omp-large")).toBeNull();
    fireEvent.click(screen.getByTestId("model-row-codex-gpt-5"));
    expect(onSelect).toHaveBeenCalledWith("codex", "gpt-5");
  });

  it("marks the current model in search results unless a preset owns the selection", () => {
    const state = browserState({ searchQuery: "large" });
    const view = render(<ModelBrowser state={state} onSelect={vi.fn()} />);
    expect(screen.getByTestId("model-row-omp-large").getAttribute("aria-selected")).toBe("true");

    view.rerender(
      <ModelBrowser
        state={state}
        onSelect={vi.fn()}
        modelPresets={{ cwd: "/project", presetActive: true, apply: vi.fn() }}
      />,
    );
    expect(screen.getByTestId("model-row-omp-large").getAttribute("aria-selected")).toBe("false");
  });

  it("names the query when no model matches it", () => {
    render(<ModelBrowser state={browserState({ searchQuery: "  zzzz " })} onSelect={vi.fn()} />);
    expect(screen.getByTestId("model-search-empty").textContent).toBe(
      'modelSelector.noMatchesForQuery:{"query":"zzzz"}',
    );
  });

  it("says why the list is empty when the host offers no provider", () => {
    render(<ModelBrowser state={browserState({ providers: [] })} onSelect={vi.fn()} />);
    expect(screen.getByTestId("model-browser-no-providers").textContent).toBe(
      "modelSelector.noProvidersmodelSelector.noProvidersHint",
    );
  });

  it("keeps the empty provider explanation hidden until the host has answered", () => {
    render(
      <ModelBrowser state={browserState({ providers: [], isLoading: true })} onSelect={vi.fn()} />,
    );
    expect(screen.queryByTestId("model-browser-no-providers")).toBeNull();
  });

  it("pins profiles above the providers and applies or edits them", () => {
    const onApplyProfile = vi.fn();
    const onEditProfiles = vi.fn();
    const profiles = {
      rows: [
        {
          id: "reviewer",
          provider: "omp",
          modelId: "large",
          name: "Reviewer",
          summary: "",
          icon: "",
          color: "",
        },
      ],
      applyProfile: vi.fn(),
    };
    const view = render(
      <ModelBrowser
        state={browserState({ profiles })}
        onSelect={vi.fn()}
        onApplyProfile={onApplyProfile}
        onEditProfiles={onEditProfiles}
      />,
    );
    fireEvent.click(screen.getByTestId("model-profile-row-reviewer"));
    expect(onApplyProfile).toHaveBeenCalledWith("reviewer");

    fireEvent.click(screen.getByTestId("model-profiles-edit"));
    expect(onEditProfiles).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("tooltip").textContent).toBe("modelSelector.editProfilesLabel");

    view.rerender(
      <ModelBrowser
        state={browserState({ profiles })}
        onSelect={vi.fn()}
        showProfilesSection={false}
      />,
    );
    expect(screen.queryByTestId("model-profile-row-reviewer")).toBeNull();
    expect(screen.getByTestId("model-provider-omp")).toBeTruthy();
  });
});

describe("ModelBrowser inside one provider", () => {
  it("selects a named AIT provider before resolving identical remote model names", () => {
    const ait = modelsProvider("ait-agent", "AIT Agent", ["id1", "id2"]);
    if (ait.modelSelection.kind !== "models") throw Error("expected models");
    ait.modelSelection.rows.forEach((row, i) => {
      const name = i === 0 ? "First · team" : "Second";
      row.connection = { id: String(i), name, remoteModelId: "shared" };
      row.modelLabel = name + " · shared";
    });
    const state = browserState({ providers: [ait], view: providerView(ait.id, ait.label) });
    const onSelect = vi.fn();
    const view = render(<ModelBrowser state={state} onSelect={onSelect} />);
    expect(screen.getByText("First · team")).toBeTruthy();
    expect(screen.queryByTestId("model-row-ait-agent-id2")).toBeNull();
    fireEvent.click(screen.getByTestId("model-connection-1"));
    const connection = { id: "1", name: "Second" };
    expect(state.drillDown).toHaveBeenCalledWith("ait-agent", "AIT Agent", connection);
    expect(onSelect).not.toHaveBeenCalled();
    view.rerender(
      <ModelBrowser
        state={{ ...state, view: { ...providerView(ait.id, ait.label), connection } }}
        onSelect={onSelect}
      />,
    );
    expect(screen.queryByTestId("model-row-ait-agent-id1")).toBeNull();
    expect(screen.getByText("shared")).toBeTruthy();
    fireEvent.click(screen.getByTestId("model-row-ait-agent-id2"));
    expect(onSelect).toHaveBeenCalledWith("ait-agent", "id2");
  });

  it("shows a loading state while the provider's models are being fetched", () => {
    const loading: ProviderSelectorProvider = {
      id: "codex",
      label: "Codex",
      modelSelection: { kind: "loading" },
    };
    render(
      <ModelBrowser
        state={browserState({ providers: [loading], view: providerView("codex", "Codex") })}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText("modelSelector.loadingShort")).toBeTruthy();
    expect(screen.queryByTestId("model-row-codex-gpt-5")).toBeNull();
  });

  it("shows the provider's error and retries that provider", () => {
    const failed: ProviderSelectorProvider = {
      id: "codex",
      label: "Codex",
      modelSelection: { kind: "error", message: "codex is not installed" },
    };
    const state = browserState({ providers: [failed], view: providerView("codex", "Codex") });
    const onRetryProvider = vi.fn();
    const view = render(
      <ModelBrowser state={state} onSelect={vi.fn()} onRetryProvider={onRetryProvider} />,
    );
    expect(screen.getByText("codex is not installed")).toBeTruthy();

    fireEvent.click(screen.getByText("modelSelector.retry"));
    expect(onRetryProvider).toHaveBeenCalledWith("codex");

    view.rerender(
      <ModelBrowser
        state={state}
        onSelect={vi.fn()}
        onRetryProvider={onRetryProvider}
        isRetryingProvider
      />,
    );
    const retrying = screen.getByText("modelSelector.retrying").closest('[role="button"]');
    expect(retrying?.getAttribute("aria-disabled")).toBe("true");

    view.rerender(<ModelBrowser state={state} onSelect={vi.fn()} />);
    expect(screen.queryByText("modelSelector.retry")).toBeNull();
  });

  it("shows the empty search state for a provider that is no longer offered", () => {
    render(
      <ModelBrowser
        state={browserState({ view: providerView("retired", "Retired") })}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText("modelSelector.noMatches")).toBeTruthy();
  });

  it("filters the provider's models by the search and selects from the result", () => {
    const onSelect = vi.fn();
    render(
      <ModelBrowser
        state={browserState({ view: providerView("omp", "OMP"), searchQuery: "fast" })}
        onSelect={onSelect}
      />,
    );
    expect(screen.queryByTestId("model-row-omp-large")).toBeNull();
    fireEvent.click(screen.getByTestId("model-row-omp-fast"));
    expect(onSelect).toHaveBeenCalledWith("omp", "fast");
  });
});

describe("ModelBrowser with models picked in Settings", () => {
  const omp = modelsProvider("omp", "OMP", ["large", "fast", "huge", "tiny"]);

  it("lists the picked models, keeps the selected one in view and folds the rest", () => {
    shownModels.byProvider = { omp: ["fast"] };
    const onSelect = vi.fn();
    render(
      <ModelBrowser
        state={browserState({ providers: [omp], view: providerView("omp", "OMP") })}
        onSelect={onSelect}
      />,
    );
    expect(screen.getByTestId("model-row-omp-fast")).toBeTruthy();
    expect(screen.getByTestId("model-row-omp-large")).toBeTruthy();
    expect(screen.queryByTestId("model-row-omp-huge")).toBeNull();

    fireEvent.click(screen.getByTestId("model-browser-toggle-folded"));
    fireEvent.click(screen.getByTestId("model-row-omp-huge"));
    expect(onSelect).toHaveBeenCalledWith("omp", "huge");
  });

  it("searches every model of the provider, picked or not", () => {
    shownModels.byProvider = { omp: ["fast"] };
    render(
      <ModelBrowser
        state={browserState({
          providers: [omp],
          view: providerView("omp", "OMP"),
          searchQuery: "tiny",
        })}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByTestId("model-row-omp-tiny")).toBeTruthy();
    expect(screen.queryByTestId("model-browser-toggle-folded")).toBeNull();
  });

  it("lists every model while nothing is picked", () => {
    render(
      <ModelBrowser
        state={browserState({ providers: [omp], view: providerView("omp", "OMP") })}
        onSelect={vi.fn()}
      />,
    );
    for (const model of ["large", "fast", "huge", "tiny"]) {
      expect(screen.getByTestId(`model-row-omp-${model}`)).toBeTruthy();
    }
    expect(screen.queryByTestId("model-browser-toggle-folded")).toBeNull();
  });
});

describe("useModelBrowser", () => {
  let latest: ModelBrowserState;

  function Harness({
    hookProviders = providers,
    serverId = "host",
    cwd = "/project",
  }: {
    hookProviders?: ProviderSelectorProvider[];
    serverId?: string | null;
    cwd?: string | null;
  }) {
    latest = useModelBrowser({
      providers: hookProviders,
      selectedProvider: "omp",
      selectedModel: "large",
      isLoading: false,
      serverId,
      cwd,
    });
    const { header } = latest;
    return (
      <div>
        <h1>{header.title}</h1>
        {header.back ? (
          <button type="button" onClick={header.back.onPress}>
            Back
          </button>
        ) : null}
        {header.actions}
        {header.search ? (
          <input
            key={header.search.resetKey}
            data-testid={header.search.testID}
            data-reset-key={header.search.resetKey}
            placeholder={header.search.placeholder}
            onChange={(event) => header.search?.onChange(event.target.value)}
            onFocus={header.search.onFocus}
            onBlur={header.search.onBlur}
          />
        ) : null}
      </div>
    );
  }

  beforeEach(() => {
    useProviderSettingsStore.setState({
      serverId: null,
      provider: null,
      cwd: undefined,
      overlayParentLayer: 0,
      visible: false,
    });
  });

  it("starts on the all-providers view with a cross-provider search", () => {
    render(<Harness />);
    expect(latest.view).toEqual({ kind: "all" });
    expect(latest.isProviderView).toBe(false);
    expect(screen.getByRole("heading").textContent).toBe("modelSelector.title");
    expect(screen.getByTestId("model-search-all-input").getAttribute("placeholder")).toBe(
      "modelSelector.searchAllPlaceholder",
    );
    expect(screen.queryByText("Back")).toBeNull();
  });

  it("tracks the search text and focus, and clears both when the view changes", () => {
    render(<Harness />);
    const input = screen.getByTestId("model-search-all-input");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "gpt" } });
    expect(latest.searchQuery).toBe("gpt");
    expect(latest.isSearchFocused).toBe(true);
    fireEvent.blur(input);
    expect(latest.isSearchFocused).toBe(false);

    fireEvent.focus(screen.getByTestId("model-search-all-input"));
    act(() => latest.drillDown("codex", "Codex"));
    expect(latest.view).toEqual({ kind: "provider", providerId: "codex", providerLabel: "Codex" });
    expect(latest.searchQuery).toBe("");
    expect(latest.isSearchFocused).toBe(false);
    expect(screen.getByRole("heading").textContent).toBe("Codex");

    const providerSearch = screen.getByTestId("model-search-input");
    expect(providerSearch.getAttribute("data-reset-key")).toMatch(/^codex:/);
    fireEvent.focus(providerSearch);
    fireEvent.change(providerSearch, { target: { value: "5" } });
    expect(latest.searchQuery).toBe("5");
    expect(latest.isSearchFocused).toBe(true);
    fireEvent.blur(providerSearch);
    expect(latest.isSearchFocused).toBe(false);

    fireEvent.click(screen.getByText("Back"));
    expect(latest.view).toEqual({ kind: "all" });
    expect(latest.searchQuery).toBe("");
  });

  it("opens the provider's settings above the selector's own overlay layer", () => {
    render(<Harness />);
    act(() => latest.drillDown("codex", "Codex"));

    const settings = screen.getByRole("button", {
      name: 'modelSelector.openProviderSettings:{"provider":"Codex"}',
    });
    fireEvent.click(settings);
    expect(useProviderSettingsStore.getState()).toMatchObject({
      serverId: "host",
      provider: "codex",
      cwd: "/project",
      overlayParentLayer: 4,
      visible: true,
    });
  });

  it("disables provider settings when no host is selected", () => {
    render(<Harness serverId={null} cwd={null} />);
    act(() => latest.drillDown("codex", "Codex"));

    const settings = screen.getByTestId("selector-header-settings-codex");
    expect(settings.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(settings);
    expect(useProviderSettingsStore.getState().visible).toBe(false);
  });

  it("returns from an AIT connection to the names even with a sole outer provider", () => {
    render(<Harness hookProviders={[modelsProvider("ait-agent", "AIT Agent", ["id"])]} />);
    act(() => latest.drillDown("ait-agent", "AIT Agent", { id: "1", name: "Team" }));
    expect(screen.getByRole("heading").textContent).toBe("Team");
    fireEvent.click(screen.getByText("Back"));
    expect(latest.view).toEqual(providerView("ait-agent", "AIT Agent"));
    expect(screen.queryByText("Back")).toBeNull();
  });

  it("has no way back to the provider list when there is only one provider", () => {
    render(<Harness hookProviders={[providers[0]]} />);
    act(() => latest.drillDown("omp", "OMP"));
    expect(screen.getByRole("heading").textContent).toBe("OMP");
    expect(screen.queryByText("Back")).toBeNull();
  });

  it("returns to the full list and clears the search on showAll", () => {
    render(<Harness />);
    act(() => latest.drillDown("codex", "Codex"));
    fireEvent.change(screen.getByTestId("model-search-input"), { target: { value: "5" } });
    act(() => latest.showAll());
    expect(latest.view).toEqual({ kind: "all" });
    expect(latest.searchQuery).toBe("");
    expect(latest.selectedModelLabel).toBe("large");
  });
});

describe("ModelBrowser provider rows", () => {
  it("says on each provider's row whether its models are loading or failed", () => {
    const loading: ProviderSelectorProvider = {
      id: "codex",
      label: "Codex",
      modelSelection: { kind: "loading" },
    };
    const failed: ProviderSelectorProvider = {
      id: "claude",
      label: "Claude",
      modelSelection: { kind: "error", message: "not installed" },
    };
    render(
      <ModelBrowser
        state={browserState({ providers: [providers[0]!, loading, failed] })}
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByTestId("model-provider-codex").textContent).toContain(
      "modelSelector.loadingShort",
    );
    expect(screen.getByTestId("model-provider-claude").textContent).toContain(
      "modelSelector.error",
    );
    expect(screen.getByTestId("model-provider-omp").textContent).toContain(
      "modelSelector.modelCountPlural",
    );
  });
});
