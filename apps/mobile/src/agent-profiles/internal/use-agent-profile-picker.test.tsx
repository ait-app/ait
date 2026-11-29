/** @vitest-environment jsdom */
import type { ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import type { AgentProfile } from "@ait/protocol/messages";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeCreateAgentSelectionPreferences } from "@/create-agent-preferences/preferences";
import { i18n } from "@/i18n/i18next";
import {
  useAgentProfilePicker,
  type AgentProfileApplyTarget,
  type UseAgentProfilePickerInput,
} from "./use-agent-profile-picker";

type Preferences = Parameters<typeof mergeCreateAgentSelectionPreferences>[0]["preferences"];

const store = vi.hoisted(() => ({
  config: null as { agentProfiles?: unknown[] } | null,
  features: undefined as Record<string, boolean> | undefined,
  entries: undefined as unknown[] | undefined,
  client: null as null | {
    applyAgentConfig: (agentId: string, config: unknown) => Promise<unknown>;
  },
  applyAgentConfig: vi.fn(),
  updatePreferences: vi.fn(),
  toast: { error: vi.fn(), show: vi.fn() },
}));

vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: store.config, patchConfig: vi.fn() }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({
      sessions: { h1: { client: store.client, serverInfo: { features: store.features } } },
    }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: store.entries }),
}));
vi.mock("@/hooks/use-form-preferences", () => ({
  useFormPreferences: () => ({ updatePreferences: store.updatePreferences }),
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => store.toast }));

const CLAUDE: ProviderSnapshotEntry = {
  provider: "claude",
  status: "ready",
  enabled: true,
  label: "Claude Code",
  defaultModeId: "plan",
  modes: [{ id: "plan", label: "Plan" }],
  models: [{ provider: "claude", id: "claude-opus-5", label: "Opus 5", isDefault: true }],
};

const review: AgentProfile = {
  id: "review",
  name: "Reviewer",
  icon: "eye",
  color: "sky",
  provider: "claude",
  model: " claude-opus-5 ",
  modeId: "plan",
  thinkingOptionId: "think",
  featureValues: { fast: true },
};
const bare: AgentProfile = { id: "bare", name: "Defaults", provider: "claude" };
const codex: AgentProfile = { id: "codex", name: "Codex", provider: "codex", model: "gpt-5" };

const PROVIDERS = ["claude"] as const;
const EMPTY_PREFERENCES = {} as Preferences;

function agentTarget(
  availableModeIds: readonly string[] | null = ["plan"],
): AgentProfileApplyTarget {
  return { kind: "agent", agentId: "agent-1", availableModeIds };
}

function renderPicker(input: Partial<UseAgentProfilePickerInput> = {}) {
  const props: UseAgentProfilePickerInput = {
    serverId: "h1",
    availableProviders: PROVIDERS,
    target: agentTarget(),
    ...input,
  };
  return renderHook(() => useAgentProfilePicker(props));
}

async function apply(result: { current: ReturnType<typeof useAgentProfilePicker> }, id: string) {
  await act(async () => {
    result.current?.applyProfile(id);
  });
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  store.config = { agentProfiles: [review, bare, codex] };
  store.features = { agentProfiles: true, agentConfigApply: true };
  store.entries = [CLAUDE];
  store.applyAgentConfig.mockReset().mockResolvedValue(null);
  store.client = { applyAgentConfig: store.applyAgentConfig };
  store.updatePreferences
    .mockReset()
    .mockImplementation(async (update: (current: Preferences) => Preferences) =>
      update(EMPTY_PREFERENCES),
    );
  store.toast.error.mockReset();
  store.toast.show.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("useAgentProfilePicker", () => {
  it("offers only profiles this composer's providers can run, summarised with host labels", () => {
    const { result } = renderPicker();

    expect(result.current?.rows).toEqual([
      {
        id: "review",
        provider: "claude",
        modelId: "claude-opus-5",
        icon: "eye",
        color: "sky",
        name: "Reviewer",
        summary: "Claude Code · Opus 5 · Plan · Think · 1 feature",
      },
      {
        id: "bare",
        provider: "claude",
        modelId: "",
        icon: "",
        color: "",
        name: "Defaults",
        summary: "Claude Code",
      },
    ]);
  });

  it("returns an empty section on a supported host with nothing applicable", () => {
    const { result } = renderPicker({ availableProviders: ["gemini"] });

    expect(result.current?.rows).toEqual([]);
  });

  it("returns nothing while the config loads or on a host without profile support", () => {
    store.config = null;
    expect(renderPicker().result.current).toBeNull();
    cleanup();

    store.config = { agentProfiles: [review] };
    store.features = { agentProfiles: true };
    expect(renderPicker().result.current).toBeNull();
    cleanup();

    expect(renderPicker({ serverId: null }).result.current).toBeNull();
  });

  it("hands the draft composer the profile with blank fields resolved away", async () => {
    const applyProfile = vi.fn();
    const { result } = renderPicker({ target: { kind: "draft", controls: { applyProfile } } });

    await apply(result, "review");
    expect(applyProfile).toHaveBeenCalledWith({
      provider: "claude",
      modelId: "claude-opus-5",
      modeId: "plan",
      thinkingOptionId: "think",
      featureValues: { fast: true },
    });

    await apply(result, "bare");
    expect(applyProfile).toHaveBeenLastCalledWith({
      provider: "claude",
      modelId: "",
      modeId: "",
      thinkingOptionId: "",
      featureValues: {},
    });
    expect(store.applyAgentConfig).not.toHaveBeenCalled();
  });

  it("ignores a profile it does not offer", async () => {
    const applyProfile = vi.fn();
    const { result } = renderPicker({ target: { kind: "draft", controls: { applyProfile } } });

    await apply(result, "codex");
    await apply(result, "missing");

    expect(applyProfile).not.toHaveBeenCalled();
  });

  it("applies a profile to a running agent, relays the provider's notice and remembers the choice", async () => {
    store.applyAgentConfig.mockResolvedValue({
      type: "warning",
      message: "Model restarts the turn",
    });
    const { result } = renderPicker();

    await apply(result, "review");

    expect(store.applyAgentConfig).toHaveBeenCalledWith("agent-1", {
      modelId: "claude-opus-5",
      modeId: "plan",
      thinkingOptionId: "think",
      featureValues: { fast: true },
    });
    expect(store.toast.show).toHaveBeenCalledWith("Model restarts the turn", {
      variant: "warning",
      durationMs: 5000,
    });
    expect(store.updatePreferences).toHaveBeenCalledTimes(1);
    await expect(store.updatePreferences.mock.results[0]?.value).resolves.toEqual(
      mergeCreateAgentSelectionPreferences({
        preferences: EMPTY_PREFERENCES,
        provider: "claude",
        modelId: "claude-opus-5",
        modeId: "plan",
        thinkingOptionId: "think",
        featureValues: { fast: true },
      }),
    );
  });

  it("leaves the agent's settings alone for every field the profile does not name", async () => {
    const { result } = renderPicker();

    await apply(result, "bare");

    expect(store.applyAgentConfig).toHaveBeenCalledWith("agent-1", {});
    await expect(store.updatePreferences.mock.results[0]?.value).resolves.toEqual(
      mergeCreateAgentSelectionPreferences({
        preferences: EMPTY_PREFERENCES,
        provider: "claude",
        modelId: "",
        modeId: "",
        thinkingOptionId: "",
      }),
    );
    expect(store.toast.show).not.toHaveBeenCalled();
  });

  it("drops a mode the running agent does not have instead of sending it", async () => {
    const { result } = renderPicker({ target: agentTarget(["default", "acceptEdits"]) });

    await apply(result, "review");

    expect(store.applyAgentConfig).toHaveBeenCalledWith("agent-1", {
      modelId: "claude-opus-5",
      thinkingOptionId: "think",
      featureValues: { fast: true },
    });
  });

  it("does nothing while the agent's modes are unknown or the host has no client", async () => {
    const unknownModes = renderPicker({ target: agentTarget(null) });
    await apply(unknownModes.result, "review");
    expect(store.applyAgentConfig).not.toHaveBeenCalled();
    cleanup();

    store.client = null;
    const disconnected = renderPicker();
    await apply(disconnected.result, "review");
    expect(store.applyAgentConfig).not.toHaveBeenCalled();
    expect(store.updatePreferences).not.toHaveBeenCalled();
  });

  it("reports a rejected apply and does not remember a choice the agent never took", async () => {
    store.applyAgentConfig.mockRejectedValue(new Error("model is not available"));
    const { result } = renderPicker();

    await apply(result, "review");

    expect(store.toast.error).toHaveBeenCalledWith("model is not available");
    expect(store.updatePreferences).not.toHaveBeenCalled();
  });

  it("runs through the composer's shared gate so a busy composer applies nothing", async () => {
    const busyGate = { busy: true, run: vi.fn(async () => undefined) };
    const { result } = renderPicker({ gate: busyGate });

    await apply(result, "review");

    expect(busyGate.run).toHaveBeenCalledTimes(1);
    expect(store.applyAgentConfig).not.toHaveBeenCalled();
  });
});
