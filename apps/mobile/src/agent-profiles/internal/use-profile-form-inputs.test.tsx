/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProfileFormModel, AgentProfileFormState } from "./profile-form-model";
import { useAgentProfileFormCatalog, useAgentProfileFormFeatures } from "./use-profile-form-inputs";

const store = vi.hoisted(() => ({
  snapshot: { entries: undefined as unknown[] | undefined, error: null as string | null },
  snapshotArgs: vi.fn(),
  client: null as null | { listProviderFeatures: (input: unknown) => Promise<unknown> },
  listProviderFeatures: vi.fn(),
  connected: true,
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: (serverId: string, options: unknown) => {
    store.snapshotArgs(serverId, options);
    return store.snapshot;
  },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => store.client,
  useHostRuntimeIsConnected: () => store.connected,
}));

function createModel() {
  const model = {
    applyProviderCatalog: vi.fn(),
    applyFeatures: vi.fn(),
    applyFeaturesUnavailable: vi.fn(),
  };
  return { spies: model, model: model as unknown as AgentProfileFormModel };
}

function formState(
  featureRequest: { provider: string; modelId?: string } | null,
  featureRequestKey: string | null,
): AgentProfileFormState {
  return { featureRequest, featureRequestKey } as unknown as AgentProfileFormState;
}

let queryClient: QueryClient;
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const fastFeature = { id: "fast", label: "Fast mode", type: "toggle", value: false };

beforeEach(() => {
  queryClient = new QueryClient();
  store.snapshot = { entries: undefined, error: null };
  store.snapshotArgs.mockReset();
  store.listProviderFeatures.mockReset().mockResolvedValue({ features: [fastFeature] });
  store.client = { listProviderFeatures: store.listProviderFeatures };
  store.connected = true;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("useAgentProfileFormCatalog", () => {
  it("feeds the host-wide provider catalog to the form once it has loaded", () => {
    const { model, spies } = createModel();
    const { result, rerender } = renderHook(
      () => useAgentProfileFormCatalog({ serverId: "h1", model }),
      { wrapper },
    );

    // Profiles are host config, so the catalog is not scoped to any workspace directory.
    expect(store.snapshotArgs).toHaveBeenCalledWith("h1", { cwd: null });
    expect(spies.applyProviderCatalog).not.toHaveBeenCalled();
    expect(result.current === store.snapshot).toBe(true);

    const entries = [{ provider: "claude" }];
    store.snapshot = { entries, error: null };
    rerender();
    expect(spies.applyProviderCatalog).toHaveBeenCalledTimes(1);
    expect(spies.applyProviderCatalog).toHaveBeenCalledWith(entries);

    rerender();
    expect(spies.applyProviderCatalog).toHaveBeenCalledTimes(1);
  });
});

describe("useAgentProfileFormFeatures", () => {
  it("lists the selected combination's features in the daemon's home directory", async () => {
    const { model, spies } = createModel();
    const state = formState({ provider: "claude", modelId: "claude-opus-5" }, "claude|opus");
    renderHook(() => useAgentProfileFormFeatures({ serverId: "h1", model, state }), { wrapper });

    await vi.waitFor(() =>
      expect(spies.applyFeatures).toHaveBeenCalledWith("claude|opus", [fastFeature]),
    );
    expect(store.listProviderFeatures).toHaveBeenCalledWith({
      provider: "claude",
      modelId: "claude-opus-5",
      cwd: "~",
    });
    expect(spies.applyFeaturesUnavailable).not.toHaveBeenCalled();
  });

  it("treats a provider without a feature list as having none", async () => {
    store.listProviderFeatures.mockResolvedValue({});
    const { model, spies } = createModel();
    const state = formState({ provider: "claude" }, "claude|");
    renderHook(() => useAgentProfileFormFeatures({ serverId: "h1", model, state }), { wrapper });

    await vi.waitFor(() => expect(spies.applyFeatures).toHaveBeenCalledWith("claude|", []));
  });

  it("never hands one combination's features to the next while its request is in flight", async () => {
    const { model, spies } = createModel();
    let answerSonnet: (payload: unknown) => void = () => undefined;
    store.listProviderFeatures
      .mockResolvedValueOnce({ features: [fastFeature] })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answerSonnet = resolve;
        }),
      );
    let state = formState({ provider: "claude", modelId: "opus" }, "claude|opus");
    const { rerender } = renderHook(
      () => useAgentProfileFormFeatures({ serverId: "h1", model, state }),
      { wrapper },
    );
    await vi.waitFor(() => expect(spies.applyFeatures).toHaveBeenCalledTimes(1));

    state = formState({ provider: "claude", modelId: "sonnet" }, "claude|sonnet");
    rerender();
    await vi.waitFor(() => expect(store.listProviderFeatures).toHaveBeenCalledTimes(2));
    expect(spies.applyFeatures).toHaveBeenCalledTimes(1);

    answerSonnet({ features: [] });
    await vi.waitFor(() =>
      expect(spies.applyFeatures).toHaveBeenLastCalledWith("claude|sonnet", []),
    );
    expect(spies.applyFeatures).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      "the host reports an error",
      () => store.listProviderFeatures.mockResolvedValue({ error: "provider is not installed" }),
    ],
    ["the request fails", () => store.listProviderFeatures.mockRejectedValue(new Error("timeout"))],
  ])("marks the features unavailable when %s", async (_name, arrange) => {
    arrange();
    const { model, spies } = createModel();
    const state = formState({ provider: "codex" }, "codex|");
    renderHook(() => useAgentProfileFormFeatures({ serverId: "h1", model, state }), { wrapper });

    await vi.waitFor(() => expect(spies.applyFeaturesUnavailable).toHaveBeenCalledWith("codex|"));
    expect(spies.applyFeatures).not.toHaveBeenCalled();
  });

  it.each([
    ["no combination is selected", () => undefined, formState(null, null)],
    [
      "the host is disconnected",
      () => (store.connected = false),
      formState({ provider: "claude" }, "claude|"),
    ],
    [
      "the host has no client",
      () => (store.client = null),
      formState({ provider: "claude" }, "claude|"),
    ],
  ])("asks for nothing while %s", (_name, arrange, state) => {
    arrange();
    const { model, spies } = createModel();
    renderHook(() => useAgentProfileFormFeatures({ serverId: "h1", model, state }), { wrapper });

    expect(queryClient.isFetching()).toBe(0);
    expect(store.listProviderFeatures).not.toHaveBeenCalled();
    expect(spies.applyFeatures).not.toHaveBeenCalled();
    expect(spies.applyFeaturesUnavailable).not.toHaveBeenCalled();
  });
});
