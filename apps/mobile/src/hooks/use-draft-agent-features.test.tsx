// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProvider } from "@ait/protocol/agent-types";
import { useDraftAgentFeatures } from "./use-draft-agent-features";

const { client, updatePreferences } = vi.hoisted(() => ({
  client: { listProviderFeatures: vi.fn() },
  updatePreferences: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => client,
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("./use-form-preferences", () => ({
  useFormPreferences: () => ({ preferences: {}, updatePreferences }),
  mergeProviderPreferences: ({
    preferences,
    provider,
    updates,
  }: {
    preferences: unknown;
    provider: string;
    updates: unknown;
  }) => ({ preferences, provider, updates }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const toggle = { type: "toggle", id: "fast", label: "Fast", value: false };

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function renderFeatures(initial: { provider: AgentProvider | null; cwd?: string }) {
  return renderHook(
    ({ provider, cwd }: { provider: AgentProvider | null; cwd?: string }) =>
      useDraftAgentFeatures({
        serverId: "host",
        provider,
        cwd: cwd ?? "/project",
        modeId: "plan",
        modelId: null,
        thinkingOptionId: "high",
      }),
    { initialProps: initial, wrapper },
  );
}

beforeEach(() => {
  client.listProviderFeatures.mockReset();
  client.listProviderFeatures.mockResolvedValue({ features: [toggle] });
  updatePreferences.mockReset();
  updatePreferences.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useDraftAgentFeatures", () => {
  it("selects a saved Cloud environment for this draft only and can return to GitHub", async () => {
    client.listProviderFeatures.mockResolvedValue({
      features: [{ id: "environmentId", type: "select", value: "auto", options: [] }],
    });
    const { result } = renderFeatures({ provider: "codex-cloud" });
    await waitFor(() => expect(result.current.features[0]?.value).toBe("auto"));
    act(() => result.current.setFeatureValue("environmentId", "__enter__"));
    expect(result.current.cloudEnvironmentEditor?.initialValue).toBe("");
    expect(result.current.featureValues).toBeUndefined();
    act(() => {
      result.current.setFeatureValue("environmentId", "env_123");
      result.current.cloudEnvironmentEditor?.close();
    });
    expect(result.current.cloudEnvironmentEditor).toBeUndefined();
    expect(result.current.featureValues).toEqual({ environmentId: "env_123" });
    expect(result.current.features[0]).toMatchObject({
      value: "env_123",
      options: expect.arrayContaining([{ id: "env_123", label: "env_123" }]),
    });
    act(() => result.current.setFeatureValue("environmentId", "auto"));
    expect(result.current.featureValues).toEqual({ environmentId: "auto" });
    expect(updatePreferences).not.toHaveBeenCalled();
  });

  it("does not ask the host without a working directory", () => {
    const { result } = renderFeatures({ provider: "codex", cwd: "  " });
    expect(client.listProviderFeatures).not.toHaveBeenCalled();
    expect(result.current.features).toEqual([]);
    expect(result.current.featureValues).toBeUndefined();
  });

  it("keeps the chosen environment while the host refreshes Cloud features", async () => {
    client.listProviderFeatures.mockResolvedValue({
      features: [{ id: "environmentId", type: "select", value: "auto", options: [] }],
    });
    const { result, rerender } = renderFeatures({ provider: "codex-cloud" });
    await waitFor(() => expect(result.current.features[0]?.value).toBe("auto"));
    act(() => result.current.setFeatureValue("environmentId", "env_project"));
    rerender({ provider: "codex-cloud", cwd: "/project/worktree" });
    expect(result.current.isLoading).toBe(true);
    expect(result.current.featureValues).toEqual({ environmentId: "env_project" });
    await waitFor(() => expect(result.current.features[0]?.value).toBe("env_project"));
  });

  it("requests features for the draft's mode and thinking option", async () => {
    const { result } = renderFeatures({ provider: "codex" });
    await waitFor(() => expect(result.current.features).toEqual([toggle]));
    expect(client.listProviderFeatures).toHaveBeenCalledWith({
      provider: "codex",
      cwd: "/project",
      modeId: "plan",
      thinkingOptionId: "high",
    });
  });

  it("offers no features when the host reports an error", async () => {
    client.listProviderFeatures.mockResolvedValue({ error: "provider offline" });
    const { result } = renderFeatures({ provider: "codex" });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.features).toEqual([]);
  });

  it("stores a changed value locally and in provider preferences", async () => {
    const { result } = renderFeatures({ provider: "codex" });
    await waitFor(() => expect(result.current.features).toEqual([toggle]));

    act(() => result.current.setFeatureValue("fast", true));
    expect(result.current.featureValues).toEqual({ fast: true });
    expect(result.current.features).toEqual([{ ...toggle, value: true }]);
    expect(updatePreferences).toHaveBeenCalledTimes(1);
    const update = updatePreferences.mock.calls[0]?.[0] as (current: unknown) => unknown;
    expect(update({ existing: true })).toEqual({
      preferences: { existing: true },
      provider: "codex",
      updates: { featureValues: { fast: true } },
    });

    const before = result.current.featureValues;
    act(() => result.current.setFeatureValue("fast", true));
    expect(result.current.featureValues).toBe(before);
  });

  it("warns when the preference cannot be persisted", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    updatePreferences.mockRejectedValueOnce(new Error("disk full"));
    const { result } = renderFeatures({ provider: "codex" });
    await waitFor(() => expect(result.current.features).toEqual([toggle]));

    act(() => result.current.setFeatureValue("fast", true));
    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        "[useDraftAgentFeatures] persist feature preference failed",
        expect.any(Error),
      ),
    );
  });

  it("keeps a value without persisting it while no provider is chosen", () => {
    const { result } = renderFeatures({ provider: null });
    act(() => result.current.setFeatureValue("fast", true));
    expect(updatePreferences).not.toHaveBeenCalled();
  });

  it("clears local values when the user switches provider", async () => {
    const { result, rerender } = renderFeatures({ provider: "codex" });
    await waitFor(() => expect(result.current.features).toEqual([toggle]));
    act(() => result.current.setFeatureValue("fast", true));
    expect(result.current.featureValues).toEqual({ fast: true });

    rerender({ provider: "claude" });
    await waitFor(() => expect(result.current.featureValues).toBeUndefined());
    await waitFor(() => expect(result.current.features).toEqual([toggle]));
  });

  it("starts tracking a provider chosen after an empty draft", async () => {
    const { result, rerender } = renderFeatures({ provider: null });
    rerender({ provider: "codex" });
    await waitFor(() => expect(result.current.features).toEqual([toggle]));
    expect(result.current.featureValues).toBeUndefined();
  });
});
