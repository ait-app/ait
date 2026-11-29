// @vitest-environment jsdom
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type {
  ScheduleFeatureRequest,
  ScheduleFormModel,
  ScheduleFormState,
} from "./schedule-form-model";
import { useScheduleFormFeatures } from "./use-schedule-form-features";

const h = vi.hoisted(() => ({
  client: { current: null as null | { listProviderFeatures: ReturnType<typeof vi.fn> } },
  connected: { current: true },
  serverIds: [] as string[],
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (serverId: string) => {
    h.serverIds.push(serverId);
    return h.client.current;
  },
  useHostRuntimeIsConnected: () => h.connected.current,
}));

let queryClient: QueryClient;
const model = { applyFeatures: vi.fn(), applyFeaturesUnavailable: vi.fn() };
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

function state(request: ScheduleFeatureRequest | null, key: string | null): ScheduleFormState {
  return { featureRequest: request, featureRequestKey: key } as ScheduleFormState;
}

function mount(initial: ScheduleFormState) {
  return renderHook(
    (current: ScheduleFormState) =>
      useScheduleFormFeatures(model as unknown as ScheduleFormModel, current),
    { wrapper, initialProps: initial },
  );
}

const request: ScheduleFeatureRequest = { serverId: "local", cwd: "/repo", provider: "codex" };

beforeEach(async () => {
  await i18n.changeLanguage("en");
  queryClient = new QueryClient();
  h.client.current = { listProviderFeatures: vi.fn(async () => ({ features: [], error: null })) };
  h.connected.current = true;
  h.serverIds.length = 0;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.clearAllMocks();
});

describe("useScheduleFormFeatures", () => {
  it("asks the schedule's host for the provider's features and hands them to the form", async () => {
    const features = [{ id: "fast_mode", label: "Fast" }];
    h.client.current!.listProviderFeatures.mockResolvedValue({ features, error: null });
    mount(state(request, "key-1"));

    await waitFor(() => expect(model.applyFeatures).toHaveBeenCalledWith("key-1", features));
    expect(h.serverIds).toContain("local");
    expect(h.client.current!.listProviderFeatures).toHaveBeenCalledExactlyOnceWith({
      provider: "codex",
      cwd: "/repo",
    });
    expect(model.applyFeaturesUnavailable).not.toHaveBeenCalled();
  });

  it("scopes the request to the chosen model, mode and effort", async () => {
    mount(state({ ...request, model: "gpt-5", modeId: "plan", thinkingOptionId: "high" }, "key-2"));

    await waitFor(() => expect(model.applyFeatures).toHaveBeenCalledWith("key-2", []));
    expect(h.client.current!.listProviderFeatures).toHaveBeenCalledExactlyOnceWith({
      provider: "codex",
      cwd: "/repo",
      model: "gpt-5",
      modeId: "plan",
      thinkingOptionId: "high",
    });
  });

  it("treats a response without a feature list as no features", async () => {
    h.client.current!.listProviderFeatures.mockResolvedValue({ error: null });
    mount(state(request, "key-3"));
    await waitFor(() => expect(model.applyFeatures).toHaveBeenCalledWith("key-3", []));
  });

  it("tells the form when the host cannot list features", async () => {
    h.client.current!.listProviderFeatures.mockResolvedValue({ error: "provider offline" });
    mount(state(request, "key-4"));

    await waitFor(() => expect(model.applyFeaturesUnavailable).toHaveBeenCalledWith("key-4"));
    expect(model.applyFeatures).not.toHaveBeenCalled();
  });

  it("never hands one request's features to the next request's key", async () => {
    const first = [{ id: "fast_mode" }];
    let release: (value: { features: unknown[]; error: null }) => void = () => {};
    h.client
      .current!.listProviderFeatures.mockResolvedValueOnce({ features: first, error: null })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
    const view = mount(state(request, "key-a"));
    await waitFor(() => expect(model.applyFeatures).toHaveBeenCalledWith("key-a", first));

    view.rerender(state({ ...request, provider: "claude" }, "key-b"));
    await waitFor(() => expect(h.client.current!.listProviderFeatures).toHaveBeenCalledTimes(2));
    expect(model.applyFeatures).toHaveBeenCalledTimes(1);

    const second = [{ id: "plan_mode" }];
    release({ features: second, error: null });
    await waitFor(() => expect(model.applyFeatures).toHaveBeenLastCalledWith("key-b", second));
    expect(model.applyFeatures).toHaveBeenCalledTimes(2);
  });

  it("does not ask without a request, a client or a connection", () => {
    mount(state(null, null));
    expect(h.serverIds).toContain("");
    cleanup();

    h.connected.current = false;
    mount(state(request, "key-5"));
    cleanup();

    h.connected.current = true;
    const listed = h.client.current!.listProviderFeatures;
    h.client.current = null;
    mount(state(request, "key-6"));

    expect(listed).not.toHaveBeenCalled();
    expect(model.applyFeatures).not.toHaveBeenCalled();
    expect(model.applyFeaturesUnavailable).not.toHaveBeenCalled();
  });
});
