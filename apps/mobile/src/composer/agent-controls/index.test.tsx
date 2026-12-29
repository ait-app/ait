/** @vitest-environment jsdom */
import React, { type ComponentProps, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { AgentFeature } from "@ait/protocol/agent-types";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { AgentControls, DraftAgentControls } from "./index";

const SERVER = "server-1";
const AGENT = "agent-1";

const h = vi.hoisted(() => ({
  compact: false,
  profiles: null as unknown,
  profilesInput: null as unknown,
  modelSelector: null as unknown,
  pickerAwaitingChoice: false,
  pickerClose: null as unknown as () => void,
  modelSheet: null as unknown,
  snapshot: null as unknown,
  snapshotArgs: null as unknown,
  updatePreferences: null as unknown as (updater: unknown) => Promise<void>,
  commandCenter: null as unknown,
  presetContext: null as unknown,
  presetContextInput: null as unknown,
  presetPermissionDenied: false,
  modeControl: null as unknown,
  toast: null as unknown,
  showNotice: null as unknown as (toast: unknown, notice: unknown) => void,
  showConfigError: null as unknown as (...args: unknown[]) => void,
  routerPush: null as unknown as (route: unknown) => void,
}));

vi.mock("@/components/rename-modal", () => ({
  AdaptiveRenameModal: (props: { onSubmit: (id: string) => void }) => (
    <button data-testid="save-environment" onClick={() => props.onSubmit("  env_42  ")} />
  ),
}));
vi.mock("@/agent-profiles", () => ({
  useAgentProfilePicker: (input: unknown) => {
    h.profilesInput = input;
    return h.profiles;
  },
}));
vi.mock("./model-sheet", () => ({
  CompactModelSheet: (props: { children: ReactNode }) => {
    h.modelSheet = props;
    return <div data-testid="compact-model-sheet">{props.children}</div>;
  },
}));
// The picker is its own component; this stand-in keeps its props and shows the footer row the
// controls hand it, which is where the desktop thinking level lives. The footer is told whether
// a model pick left the picker open for it, and how to close the picker.
vi.mock("@/components/combined-model-selector", () => ({
  CombinedModelSelector: (props: {
    footer?: (picker: { awaitingChoice: boolean; close: () => void }) => ReactNode;
  }) => {
    h.modelSelector = props;
    return (
      <div data-testid="model-selector">
        {props.footer?.({ awaitingChoice: h.pickerAwaitingChoice, close: h.pickerClose })}
      </div>
    );
  },
}));
vi.mock("@/components/ui/combobox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/combobox")>();
  return {
    ...actual,
    Combobox: (props: ComponentProps<typeof actual.Combobox>) =>
      props.open ? (
        <div data-testid="combobox" data-value={props.value} data-title={props.title ?? ""}>
          <button data-testid="combobox-dismiss" onClick={() => props.onOpenChange?.(false)} />
          {props.options.map((option) =>
            props.renderOption ? (
              <span key={option.id} data-testid={`option-${option.id}`}>
                {props.renderOption({
                  option,
                  selected: option.id === props.value,
                  active: false,
                  onPress: () => props.onSelect(option.id),
                })}
              </span>
            ) : (
              <button
                key={option.id}
                data-testid={`option-${option.id}`}
                onClick={() => props.onSelect(option.id)}
              >
                {option.label}
              </button>
            ),
          )}
        </div>
      ) : null,
  };
});
vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => [] }));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({
  useKeyboardActionHandler: () => undefined,
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: (...args: unknown[]) => {
    h.snapshotArgs = args;
    return h.snapshot;
  },
}));
vi.mock("@/hooks/use-form-preferences", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-form-preferences")>()),
  useFormPreferences: () => ({
    preferences: {},
    updatePreferences: (updater: unknown) => h.updatePreferences(updater),
  }),
}));
vi.mock("@/command-center/agent-control-registration", () => ({
  useAgentControlCommandCenterActions: (input: unknown) => {
    h.commandCenter = input;
  },
}));
vi.mock("@/agent-controls/preset-context", () => ({
  useAgentPresetContext: (input: unknown) => {
    h.presetContextInput = input;
    return h.presetContext;
  },
}));
vi.mock("@/agent-controls/preset-permission", () => ({
  usePresetPermissionDenied: () => h.presetPermissionDenied,
}));
vi.mock("@/agent-controls/config-mutation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/agent-controls/config-mutation")>()),
  showConfigRequestError: (...args: unknown[]) => h.showConfigError(...args),
}));
vi.mock("./mode-control", () => ({
  useLiveAgentModeControl: () => h.modeControl,
  AgentModeControl: (props: { provider: string; surface?: string; onClose?: () => void }) => (
    <button
      data-testid="mode-control"
      data-provider={props.provider}
      data-surface={props.surface ?? "toolbar"}
      onClick={props.onClose}
    />
  ),
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => h.toast }));
vi.mock("@/utils/provider-notice-toast", () => ({
  showProviderNoticeToast: (toast: unknown, notice: unknown) => h.showNotice(toast, notice),
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => h.compact,
}));
vi.mock("expo-router", () => ({ router: { push: (route: unknown) => h.routerPush(route) } }));

interface ClientMock {
  applyAgentConfig: ReturnType<typeof vi.fn>;
  setAgentModel: ReturnType<typeof vi.fn>;
  setAgentThinkingOption: ReturnType<typeof vi.fn>;
  setAgentFeature: ReturnType<typeof vi.fn>;
  selectAgentModelPreset: ReturnType<typeof vi.fn>;
}

interface ModelSelectorProps {
  providers: { id: string }[];
  selectedProvider: string;
  selectedModel: string;
  disabled: boolean;
  isLoading: boolean;
  isRetryingProvider: boolean;
  serverId: string | null;
  profiles: unknown;
  modelPresets?: {
    supported?: boolean;
    selected: unknown;
    selectionKnown?: boolean;
    presetActive?: boolean;
    permissionDenied?: boolean;
    cwd?: string;
    apply: (provider: string, configuration: unknown, preset: unknown) => void;
  };
  onSelect: (provider: string, modelId: string) => void;
  awaitsFooterChoice: (provider: string, modelId: string) => boolean;
  onOpen?: () => void;
  onClose?: () => void;
  onRetryProvider?: (provider: string) => void;
  onEditProfiles?: () => void;
  onApplyProfile?: (id: string) => void;
}

interface CommandCenterInput {
  sourceId: string;
  enabled: boolean;
  controls: {
    provider: string;
    models: { selectedModelId: string | null; select: (provider: string, id: string) => unknown };
    thinking: {
      options: unknown[] | null;
      selectedId: string | null;
      select: (id: string) => void;
    };
    modes?: { options: unknown[]; selectedId: string; select: (id: string) => void };
    features: { list?: AgentFeature[]; set: (id: string, value: unknown) => void };
  };
}

function modelSelector(): ModelSelectorProps {
  return h.modelSelector as ModelSelectorProps;
}

function commandCenter(): CommandCenterInput {
  return h.commandCenter as CommandCenterInput;
}

const MODELS = [
  {
    provider: "claude",
    id: "sonnet",
    label: "Sonnet",
    isDefault: true,
    thinkingOptions: [
      { id: "low", label: "Low", isDefault: true },
      { id: "high", label: "High" },
    ],
    defaultThinkingOptionId: "low",
  },
  { provider: "claude", id: "opus", label: "Opus" },
  { provider: "claude", id: "hidden", label: "Hidden", isSelectable: false },
];

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    entries: [
      {
        provider: "claude",
        label: "Claude",
        status: "ready",
        enabled: true,
        models: MODELS,
        modes: [{ id: "default", label: "Default" }],
      },
    ],
    isLoading: false,
    isRefreshing: false,
    refresh: vi.fn(async () => undefined),
    refetchIfStale: vi.fn(),
    ...overrides,
  };
}

const TOGGLE: AgentFeature = {
  type: "toggle",
  id: "web_search",
  label: "Web search",
  value: false,
};
const SELECT: AgentFeature = {
  type: "select",
  id: "permission",
  label: "Permissions",
  value: "ask",
  options: [
    { id: "ask", label: "Ask first" },
    { id: "auto", label: "Automatic" },
  ],
};

let client: ClientMock;

function seedAgent(overrides: Partial<Agent> = {}): void {
  act(() => {
    useSessionStore.getState().setAgents(
      SERVER,
      new Map([
        [
          AGENT,
          {
            id: AGENT,
            serverId: SERVER,
            provider: "claude",
            status: "idle",
            cwd: "/repo",
            model: "sonnet",
            thinkingOptionId: null,
            features: [TOGGLE, SELECT],
            ...overrides,
          } as unknown as Agent,
        ],
      ]),
    );
  });
}

function mountLive(props: Partial<ComponentProps<typeof AgentControls>> = {}, active = true) {
  return render(
    <ComposerKeyboardScopeProvider isPaneFocused={active} isActiveComposer={active}>
      <AgentControls agentId={AGENT} serverId={SERVER} {...props} />
    </ComposerKeyboardScopeProvider>,
  );
}

function appliedPreferences(): unknown[] {
  return (h.updatePreferences as ReturnType<typeof vi.fn>).mock.calls.map(([updater]) =>
    (updater as (current: object) => unknown)({}),
  );
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.compact = false;
  h.profiles = null;
  h.profilesInput = null;
  h.modelSelector = null;
  h.pickerAwaitingChoice = false;
  h.pickerClose = vi.fn();
  h.modelSheet = null;
  h.snapshot = snapshot();
  h.snapshotArgs = null;
  h.updatePreferences = vi.fn(async () => undefined);
  h.commandCenter = null;
  h.presetContext = { data: undefined, isError: false, refetch: vi.fn(async () => undefined) };
  h.presetContextInput = null;
  h.presetPermissionDenied = false;
  h.modeControl = null;
  h.toast = { error: vi.fn(), show: vi.fn() };
  h.showNotice = vi.fn();
  h.showConfigError = vi.fn();
  h.routerPush = vi.fn();
  client = {
    applyAgentConfig: vi.fn(async () => undefined),
    setAgentModel: vi.fn(async () => ({ notice: "model changed" })),
    setAgentThinkingOption: vi.fn(async () => undefined),
    setAgentFeature: vi.fn(async () => undefined),
    selectAgentModelPreset: vi.fn(async () => undefined),
  };
  useSessionStore.getState().initializeSession(SERVER, client as unknown as DaemonClient);
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AgentControls for a live agent", () => {
  it("renders nothing until the agent is known", () => {
    const view = mountLive();

    expect(view.container.childElementCount).toBe(0);
  });

  it("offers the agent's own provider and selectable models, with the active model selected", () => {
    seedAgent();
    mountLive();

    expect(h.snapshotArgs).toEqual([SERVER, { cwd: "/repo" }]);
    expect(modelSelector()).toMatchObject({
      selectedProvider: "claude",
      selectedModel: "sonnet",
      disabled: false,
      isLoading: false,
      serverId: SERVER,
      profiles: null,
    });
    expect(modelSelector().providers.map((provider) => provider.id)).toEqual(["claude"]);
    expect(modelSelector().onEditProfiles).toBeUndefined();
    expect(screen.getByTestId("agent-thinking-selector").getAttribute("aria-label")).toBe(
      "Select thinking option (Low)",
    );
  });

  it("changes the agent's model, relays the provider's notice and remembers the choice", async () => {
    seedAgent();
    mountLive();

    await act(async () => modelSelector().onSelect("claude", "opus"));

    expect(client.setAgentModel).toHaveBeenCalledWith(AGENT, "opus");
    expect(h.showNotice).toHaveBeenCalledWith(h.toast, { notice: "model changed" });
    expect(appliedPreferences()).toEqual([
      { provider: "claude", providerPreferences: { claude: { model: "opus" } } },
    ]);
  });

  it.each([false, true])(
    "allows model selection until the Cloud thread starts (compact: %s)",
    async (compact) => {
      h.compact = compact;
      const provider = "codex-cloud";
      h.snapshot = snapshot({
        entries: [
          {
            provider,
            status: "ready",
            enabled: true,
            models: [
              { provider, id: "default", label: "Cloud default", isDefault: true },
              { provider, id: "cloud-model", label: "Cloud Model" },
            ],
          },
        ],
      });
      seedAgent({
        provider,
        features: [],
        model: "default",
        persistence: { provider, sessionId: "draft:local" },
        runtimeInfo: { provider, sessionId: null },
      });
      mountLive();
      const picker = (compact ? h.modelSheet : h.modelSelector) as ModelSelectorProps;
      expect(picker.selectedModel).toBe("default");
      await act(async () => picker.onSelect(provider, "cloud-model"));
      expect(client.setAgentModel).toHaveBeenCalledWith(AGENT, "cloud-model");

      const draft = {
        provider,
        features: [],
        model: "cloud-model",
        persistence: { provider, sessionId: "draft:local" },
      };
      seedAgent({ ...draft, status: "running" });
      expect(commandCenter().controls.models).toMatchObject({ providers: [] });
      seedAgent({ ...draft, status: "error" });
      expect(screen.getByTestId(compact ? "compact-model-sheet" : "model-selector")).toBeTruthy();

      seedAgent({
        provider,
        features: [],
        model: "cloud-model",
        runtimeInfo: { provider, sessionId: "d9c823b4-d6be-44e4-8f04-6fbeff1381b3" },
      });
      expect(screen.queryByTestId("model-selector")).toBeNull();
      expect(screen.queryByTestId("compact-model-sheet")).toBeNull();
      expect(commandCenter().controls.models).toMatchObject({ providers: [] });
      const hint = "Start a new CodexCloud agent to choose a different model.";
      fireEvent.click(screen.getByRole("button", { name: `Cloud Model. ${hint}` }));
      expect((h.toast as { show: unknown }).show).toHaveBeenCalledWith(hint, { variant: "info" });
      await act(async () => commandCenter().controls.models.select(provider, "default"));
      expect(client.setAgentModel).toHaveBeenCalledTimes(1);
    },
  );

  it("shows inherited Codex effort and switches away from Persistent in one request", async () => {
    useSessionStore.getState().updateSessionServerInfo(SERVER, {
      serverId: SERVER,
      hostname: "host",
      version: "1.0.0",
      features: { agentConfigApply: true },
    } as never);
    const high = { id: "high", label: "high" };
    const persistent = { id: "persistent", label: "persistent" };
    const model = {
      provider: "codex",
      id: "astra",
      label: "Astra",
      thinkingOptions: [high, persistent],
      defaultThinkingOptionId: "high",
    };
    h.snapshot = snapshot({
      entries: [
        {
          ...snapshot().entries[0],
          provider: "codex",
          models: [model, { ...model, id: "limited", label: "Limited", thinkingOptions: [high] }],
        },
      ],
    });
    seedAgent({
      provider: "codex",
      model: "astra",
      runtimeInfo: {
        provider: "codex",
        sessionId: null,
        model: "astra",
        thinkingOptionId: "persistent",
      },
    });
    mountLive();
    expect(modelSelector()).toMatchObject({ triggerDetail: "Persistent" });
    seedAgent({ provider: "codex", model: "astra", thinkingOptionId: "persistent" });
    await act(async () => modelSelector().onSelect("codex", "limited"));
    expect(client.applyAgentConfig).toHaveBeenCalledWith(AGENT, {
      modelId: "limited",
      thinkingOptionId: "high",
    });
    expect(client.setAgentModel).not.toHaveBeenCalled();
    expect(appliedPreferences()).toEqual([
      {
        provider: "codex",
        providerPreferences: { codex: { model: "limited", thinkingByModel: { limited: "high" } } },
      },
    ]);
  });

  it("clears an incompatible AIT effort in the model change and preserves compatible levels", async () => {
    const provider = "ait-agent";
    useSessionStore.getState().updateSessionServerInfo(SERVER, {
      serverId: SERVER,
      hostname: "host",
      version: "1.0.0",
      features: { agentConfigApply: true },
    } as never);
    const reasoning = { ...MODELS[0], provider, id: "one" };
    h.snapshot = snapshot({
      entries: [
        {
          provider,
          status: "ready",
          enabled: true,
          label: "AIT Agent",
          modes: [],
          models: [
            reasoning,
            { ...reasoning, id: "two" },
            {
              ...reasoning,
              id: "limited",
              thinkingOptions: [{ id: "default", label: "Default" }],
              defaultThinkingOptionId: "default",
            },
            { provider, id: "plain", label: "Plain" },
          ],
        },
      ],
    });
    seedAgent({ provider, model: "one", thinkingOptionId: "high" });
    mountLive();
    await act(async () => modelSelector().onSelect(provider, "two"));
    expect(client.setAgentModel).toHaveBeenCalledWith(AGENT, "two");
    await act(async () => modelSelector().onSelect(provider, "plain"));
    expect(client.applyAgentConfig).toHaveBeenCalledWith(AGENT, {
      modelId: "plain",
      thinkingOptionId: null,
    });
    await act(async () => modelSelector().onSelect(provider, "limited"));
    expect(client.applyAgentConfig).toHaveBeenCalledWith(AGENT, {
      modelId: "limited",
      thinkingOptionId: "default",
    });
    expect(client.setAgentModel).toHaveBeenCalledTimes(1);
  });

  it("resets or clears an incompatible Antigravity effort and preserves compatible levels", async () => {
    const provider = "antigravity";
    useSessionStore.getState().updateSessionServerInfo(SERVER, {
      serverId: SERVER,
      hostname: "host",
      version: "1.0.0",
      features: { agentConfigApply: true },
    } as never);
    const low = { id: "low", label: "Low" };
    const medium = { id: "medium", label: "Medium" };
    const high = { id: "high", label: "High" };
    const xhigh = { id: "xhigh", label: "XHigh" };
    h.snapshot = snapshot({
      entries: [
        {
          provider,
          status: "ready",
          enabled: true,
          label: "Antigravity",
          modes: [],
          models: [
            {
              provider,
              id: "claude-opus-5-5",
              label: "Claude Opus 5.5",
              thinkingOptions: [low, medium, high],
              defaultThinkingOptionId: "low",
            },
            {
              provider,
              id: "gemini-4-neon",
              label: "Gemini Neon",
              thinkingOptions: [low, medium, high, xhigh],
              defaultThinkingOptionId: "high",
            },
            {
              provider,
              id: "gemini-pro-orchestrator-neon",
              label: "Orchestrator (Neon)",
              thinkingOptions: [],
            },
          ],
        },
      ],
    });

    seedAgent({ provider, model: "claude-opus-5-5", thinkingOptionId: "medium" });
    const view = mountLive();
    await act(async () => modelSelector().onSelect(provider, "gemini-pro-orchestrator-neon"));
    expect(client.applyAgentConfig).toHaveBeenLastCalledWith(AGENT, {
      modelId: "gemini-pro-orchestrator-neon",
      thinkingOptionId: null,
    });
    expect(client.setAgentModel).not.toHaveBeenCalled();

    await act(async () => modelSelector().onSelect(provider, "gemini-4-neon"));
    expect(client.setAgentModel).toHaveBeenLastCalledWith(AGENT, "gemini-4-neon");
    expect(client.setAgentModel).toHaveBeenCalledTimes(1);

    view.unmount();
    seedAgent({ provider, model: "gemini-4-neon", thinkingOptionId: "xhigh" });
    mountLive();
    await act(async () => modelSelector().onSelect(provider, "claude-opus-5-5"));
    expect(client.applyAgentConfig).toHaveBeenLastCalledWith(AGENT, {
      modelId: "claude-opus-5-5",
      thinkingOptionId: "low",
    });
    expect(appliedPreferences()).toEqual([
      {
        provider,
        providerPreferences: { [provider]: { model: "gemini-pro-orchestrator-neon" } },
      },
      {
        provider,
        providerPreferences: { [provider]: { model: "gemini-4-neon" } },
      },
      {
        provider,
        providerPreferences: {
          [provider]: { model: "claude-opus-5-5", thinkingByModel: { "claude-opus-5-5": "low" } },
        },
      },
    ]);
  });

  it("clears thinkingOptionId when a target model's defaultThinkingOptionId is empty or unlisted", async () => {
    const provider = "antigravity";
    useSessionStore.getState().updateSessionServerInfo(SERVER, {
      serverId: SERVER,
      hostname: "host",
      version: "1.0.0",
      features: { agentConfigApply: true },
    } as never);
    h.snapshot = snapshot({
      entries: [
        {
          provider,
          status: "ready",
          enabled: true,
          label: "Antigravity",
          modes: [],
          models: [
            {
              provider,
              id: "source",
              label: "Source",
              thinkingOptions: [{ id: "high", label: "High" }],
              defaultThinkingOptionId: "high",
            },
            {
              provider,
              id: "empty-default",
              label: "Empty Default",
              thinkingOptions: [{ id: "low", label: "Low" }],
              defaultThinkingOptionId: "",
            },
            {
              provider,
              id: "unlisted-default",
              label: "Unlisted Default",
              thinkingOptions: [{ id: "low", label: "Low" }],
              defaultThinkingOptionId: "medium",
            },
          ],
        },
      ],
    });
    seedAgent({ provider, model: "source", thinkingOptionId: "high" });
    mountLive();

    await act(async () => modelSelector().onSelect(provider, "empty-default"));
    expect(client.applyAgentConfig).toHaveBeenLastCalledWith(AGENT, {
      modelId: "empty-default",
      thinkingOptionId: null,
    });

    await act(async () => modelSelector().onSelect(provider, "unlisted-default"));
    expect(client.applyAgentConfig).toHaveBeenLastCalledWith(AGENT, {
      modelId: "unlisted-default",
      thinkingOptionId: null,
    });
    expect(client.setAgentModel).not.toHaveBeenCalled();
  });

  it("ignores a model picked for another provider, which a running agent cannot switch to", async () => {
    seedAgent();
    mountLive();

    await act(async () => modelSelector().onSelect("codex", "gpt"));

    expect(client.setAgentModel).not.toHaveBeenCalled();
  });

  it("reports a rejected model change without touching preferences", async () => {
    seedAgent();
    const failure = new Error("model unavailable");
    client.setAgentModel.mockRejectedValue(failure);
    mountLive();

    await act(async () => modelSelector().onSelect("claude", "opus"));

    expect(h.showConfigError).toHaveBeenCalledWith(h.toast, expect.any(Function), failure, SERVER);
    expect(h.updatePreferences).not.toHaveBeenCalled();
  });

  it("changes the thinking level from the model picker's last row and remembers it for the model", async () => {
    seedAgent();
    mountLive();

    expect(modelSelector()).toMatchObject({ triggerDetail: "Low" });
    expect(screen.getByTestId("agent-thinking-option-low").getAttribute("aria-selected")).toBe(
      "true",
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-thinking-option-high"));
    });

    expect(client.setAgentThinkingOption).toHaveBeenCalledWith(AGENT, "high");
    expect(appliedPreferences()).toEqual([
      {
        provider: "claude",
        providerPreferences: {
          claude: { model: "sonnet", thinkingByModel: { sonnet: "high" } },
        },
      },
    ]);
    // The level lives inside the picker; the toolbar keeps no separate thinking menu.
    expect(screen.queryByTestId("combobox")).toBeNull();
    // A level chosen on its own leaves the picker open, and so does a press on the one in force.
    fireEvent.click(screen.getByTestId("agent-thinking-option-low"));
    expect(h.pickerClose).not.toHaveBeenCalled();
  });

  it("keeps the picker open for the level only when the pick changes to a model with several levels", () => {
    seedAgent({ model: "opus" } as Partial<Agent>);
    mountLive();
    // Sonnet offers two levels and is not the model in force.
    expect(modelSelector().awaitsFooterChoice("claude", "sonnet")).toBe(true);
    // Opus has no level to choose; another provider's model is ignored for a running agent.
    expect(modelSelector().awaitsFooterChoice("claude", "opus")).toBe(false);
    expect(modelSelector().awaitsFooterChoice("codex", "sonnet")).toBe(false);
    cleanup();

    seedAgent();
    mountLive();
    // Picking the model already in force changes nothing, so it closes as before.
    expect(modelSelector().awaitsFooterChoice("claude", "sonnet")).toBe(false);
    expect(modelSelector().awaitsFooterChoice("claude", "opus")).toBe(false);
  });

  it("closes the picker once the level is chosen after such a model pick", async () => {
    seedAgent();
    h.pickerAwaitingChoice = true;
    mountLive();

    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-thinking-option-high"));
    });
    expect(client.setAgentThinkingOption).toHaveBeenCalledWith(AGENT, "high");
    expect(h.pickerClose).toHaveBeenCalledOnce();
  });

  it("takes a press on the level in force as accepting it after such a model pick", () => {
    seedAgent();
    h.pickerAwaitingChoice = true;
    mountLive();

    fireEvent.click(screen.getByTestId("agent-thinking-option-low"));
    expect(client.setAgentThinkingOption).not.toHaveBeenCalled();
    expect(h.pickerClose).toHaveBeenCalledOnce();
  });

  it("reports a rejected thinking change", async () => {
    seedAgent();
    const failure = new Error("not supported");
    client.setAgentThinkingOption.mockRejectedValue(failure);
    mountLive();

    await act(async () => commandCenter().controls.thinking.select("high"));

    expect(h.showConfigError).toHaveBeenCalledWith(h.toast, expect.any(Function), failure, SERVER);
  });

  it("flips a toggle feature in place and returns focus to the composer", async () => {
    seedAgent();
    const onDropdownClose = vi.fn();
    mountLive({ onDropdownClose });
    const toggle = screen.getByTestId("agent-feature-web_search");
    expect(toggle.getAttribute("aria-label")).toBe("Web search: Off");

    await act(async () => {
      fireEvent.click(toggle);
    });

    expect(client.setAgentFeature).toHaveBeenCalledWith(AGENT, "web_search", true);
    expect(onDropdownClose).toHaveBeenCalledTimes(1);
    expect(appliedPreferences()).toEqual([
      {
        provider: "claude",
        providerPreferences: { claude: { featureValues: { web_search: true } } },
      },
    ]);
  });

  it("picks a select feature's value from its own menu", async () => {
    seedAgent();
    mountLive();
    const trigger = screen.getByTestId("agent-feature-permission");
    expect(trigger.textContent).toContain("Ask first");

    fireEvent.click(trigger);
    expect(screen.getByTestId("option-ask")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByText("Automatic"));
    });

    expect(client.setAgentFeature).toHaveBeenCalledWith(AGENT, "permission", "auto");

    fireEvent.click(trigger);
    expect(screen.queryByTestId("combobox")).toBeNull();
  });

  it("reports a rejected feature change", async () => {
    seedAgent();
    const failure = new Error("denied");
    client.setAgentFeature.mockRejectedValue(failure);
    mountLive();

    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-feature-web_search"));
    });

    expect(h.showConfigError).toHaveBeenCalledWith(h.toast, expect.any(Function), failure, SERVER);
    expect(h.updatePreferences).not.toHaveBeenCalled();
  });

  it("shows the speed feature as a single fast/normal toggle and an icon-only select by its value", async () => {
    seedAgent({
      features: [
        {
          type: "select",
          id: "service_tier",
          label: "Speed",
          value: "default",
          options: [
            { id: "default", label: "Default" },
            { id: "fast", label: "Fast" },
          ],
        },
        {
          type: "select",
          id: "sandbox",
          label: "Sandbox",
          value: "strict",
          desktopTrigger: "icon",
          options: [{ id: "strict", label: "Strict" }],
        },
      ] as AgentFeature[],
    });
    mountLive();

    expect(screen.getByTestId("agent-feature-sandbox").getAttribute("aria-label")).toBe(
      "Sandbox: Strict",
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId("agent-feature-service_tier"));
    });

    expect(client.setAgentFeature).toHaveBeenCalledWith(AGENT, "service_tier", "fast");
  });

  it("disables every control while the host is unreachable", () => {
    useSessionStore.getState().clearSession(SERVER);
    useSessionStore.getState().initializeSession(SERVER, null as unknown as DaemonClient);
    seedAgent();
    mountLive();

    expect(modelSelector().disabled).toBe(true);
    expect(screen.getByTestId("agent-feature-web_search").getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(commandCenter().enabled).toBe(false);
  });

  it("refreshes the provider's models when the selector opens or a retry is requested", () => {
    seedAgent();
    const onDropdownClose = vi.fn();
    h.snapshot = snapshot({ isLoading: true, isRefreshing: true });
    mountLive({ onDropdownClose });
    const current = h.snapshot as {
      refresh: ReturnType<typeof vi.fn>;
      refetchIfStale: ReturnType<typeof vi.fn>;
    };

    modelSelector().onOpen?.();
    modelSelector().onRetryProvider?.("claude");
    modelSelector().onClose?.();

    expect(current.refetchIfStale).toHaveBeenCalledWith("claude");
    expect(current.refresh).toHaveBeenCalledWith(["claude"]);
    expect(onDropdownClose).toHaveBeenCalledTimes(1);
    expect(modelSelector().isLoading).toBe(true);
    expect(modelSelector().isRetryingProvider).toBe(true);
  });

  it("falls back to the provider's manifest entry when the host has no snapshot for it", () => {
    h.snapshot = snapshot({ entries: [] });
    seedAgent({ features: [TOGGLE] });
    mountLive();

    expect(modelSelector().selectedProvider).toBe("claude");
    expect(modelSelector().selectedModel).toBe("sonnet");
    expect(screen.queryByTestId("agent-thinking-selector")).toBeNull();
  });

  it("offers the agent's profiles, limited to its provider, and opens their settings", () => {
    const applyProfile = vi.fn();
    h.profiles = { profiles: [], applyProfile };
    seedAgent();
    mountLive();

    expect(h.profilesInput).toMatchObject({
      serverId: SERVER,
      availableProviders: ["claude"],
      target: { kind: "agent", agentId: AGENT, availableModeIds: ["default"] },
    });
    expect(modelSelector().onApplyProfile).toBe(applyProfile);

    modelSelector().onEditProfiles?.();

    expect(h.routerPush).toHaveBeenCalledTimes(1);
    expect(String((h.routerPush as ReturnType<typeof vi.fn>).mock.calls[0][0])).toContain(SERVER);
  });

  it("renders the live mode control and closes through it", () => {
    h.modeControl = {
      provider: "claude",
      providerDefinitions: [],
      modeOptions: [{ id: "default", label: "Default" }],
      selectedModeId: "default",
      onSelectMode: vi.fn(),
    };
    seedAgent();
    const onDropdownClose = vi.fn();
    mountLive({ onDropdownClose });

    fireEvent.click(screen.getByTestId("mode-control"));

    expect(onDropdownClose).toHaveBeenCalledTimes(1);
    expect(commandCenter().controls.modes).toMatchObject({ selectedId: "default" });
  });
});

describe("AgentControls command center registration", () => {
  it("registers the agent's controls only for the active composer", () => {
    seedAgent();
    const view = mountLive({}, false);
    expect(commandCenter()).toMatchObject({ sourceId: `agent:${SERVER}:${AGENT}`, enabled: false });

    view.unmount();
    mountLive();
    expect(commandCenter().enabled).toBe(true);
    expect(commandCenter().controls).toMatchObject({
      provider: "claude",
      models: { selectedModelId: "sonnet" },
      thinking: { selectedId: "low" },
    });
    expect(commandCenter().controls.features.list).toEqual([TOGGLE, SELECT]);
    expect(commandCenter().controls.modes).toBeUndefined();
  });

  it("applies model, thinking and feature changes requested from the command center", async () => {
    seedAgent();
    mountLive();

    await act(async () => {
      await commandCenter().controls.models.select("claude", "opus");
    });
    await act(async () => commandCenter().controls.thinking.select("high"));
    await act(async () => commandCenter().controls.features.set("web_search", true));

    expect(client.setAgentModel).toHaveBeenCalledWith(AGENT, "opus");
    expect(client.setAgentThinkingOption).toHaveBeenCalledWith(AGENT, "high");
    expect(client.setAgentFeature).toHaveBeenCalledWith(AGENT, "web_search", true);
  });
});

describe("AgentControls with model presets", () => {
  const PRESET = { name: "Work", source: "project" };

  beforeEach(() => {
    useSessionStore.getState().updateSessionServerInfo(SERVER, {
      serverId: SERVER,
      hostname: "host",
      version: "1.0.0",
      features: { agentModelPresetSelection: true },
    } as never);
  });

  it("locks thinking and preset-owned features while a preset is selected", async () => {
    h.presetContext = {
      data: { provider: "claude", selectedModelPreset: PRESET },
      isError: false,
      refetch: vi.fn(async () => undefined),
    };
    const presetOwned: AgentFeature = {
      type: "select",
      id: "modelRole.worker",
      label: "Worker",
      value: "native",
      options: [{ id: "native", label: "Inherit" }],
    };
    seedAgent({ features: [TOGGLE, presetOwned], modelPresetRevision: 4 } as Partial<Agent>);
    mountLive();

    expect(h.presetContextInput).toMatchObject({
      serverId: SERVER,
      agentId: AGENT,
      revision: 4,
      enabled: true,
    });
    expect(modelSelector().modelPresets).toMatchObject({
      supported: true,
      selectionKnown: true,
      selected: { ...PRESET, provider: "claude" },
      cwd: "/repo",
    });
    const thinking = screen.getByTestId("agent-thinking-selector");
    expect(thinking.getAttribute("aria-disabled")).toBe("true");
    expect(thinking.getAttribute("aria-label")).toContain("Thinking");
    expect(thinking.getAttribute("aria-label")).not.toContain("Select thinking option");
    expect(commandCenter().controls.models.selectedModelId).toBeNull();
    expect(commandCenter().controls.thinking.options).toEqual([]);
    expect(commandCenter().controls.features.list).toEqual([TOGGLE]);

    await act(async () => commandCenter().controls.thinking.select("high"));
    await act(async () => commandCenter().controls.features.set("modelRole.worker", "other"));
    expect(client.setAgentThinkingOption).not.toHaveBeenCalled();
    expect(client.setAgentFeature).not.toHaveBeenCalled();

    await act(async () => commandCenter().controls.features.set("web_search", true));
    expect(client.setAgentFeature).toHaveBeenCalledWith(AGENT, "web_search", true);
    // No model row is selected under a preset, so its own model is a change like any other.
    expect(modelSelector().awaitsFooterChoice("claude", "sonnet")).toBe(true);
  });

  it("selects a preset for the agent and refreshes what is selected", async () => {
    const refetch = vi.fn(async () => undefined);
    h.presetContext = {
      data: { provider: "claude", selectedModelPreset: null },
      isError: false,
      refetch,
    };
    client.selectAgentModelPreset.mockResolvedValue({ notice: "preset applied" });
    seedAgent();
    mountLive();

    await act(async () => modelSelector().modelPresets?.apply("claude", {}, PRESET));

    expect(client.selectAgentModelPreset).toHaveBeenCalledWith(AGENT, PRESET);
    expect(h.showNotice).toHaveBeenCalledWith(h.toast, { notice: "preset applied" });
    expect(refetch).toHaveBeenCalledTimes(1);

    await act(async () => modelSelector().onSelect("claude", "opus"));
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it("does not apply a preset from another provider or one without a source, and reports a rejection", async () => {
    h.presetContext = {
      data: { provider: "claude", selectedModelPreset: null },
      isError: false,
      refetch: vi.fn(async () => undefined),
    };
    seedAgent();
    mountLive();

    await act(async () => modelSelector().modelPresets?.apply("codex", {}, PRESET));
    await act(async () => modelSelector().modelPresets?.apply("claude", {}, { name: "Work" }));
    expect(client.selectAgentModelPreset).not.toHaveBeenCalled();

    const failure = new Error("preset gone");
    client.selectAgentModelPreset.mockRejectedValue(failure);
    await act(async () => modelSelector().modelPresets?.apply("claude", {}, PRESET));
    expect(h.showConfigError).toHaveBeenCalledWith(h.toast, expect.any(Function), failure, SERVER);
  });

  it("treats the selection as unknown until the host's preset context matches the agent", () => {
    h.presetContext = {
      data: { provider: "codex", selectedModelPreset: PRESET },
      isError: false,
      refetch: vi.fn(async () => undefined),
    };
    seedAgent();
    mountLive();

    expect(modelSelector().modelPresets).toMatchObject({ selectionKnown: false, selected: null });
    expect(screen.getByTestId("agent-thinking-selector").getAttribute("aria-disabled")).toBe(
      "true",
    );
    cleanup();

    // The level may stay locked after the pick, so the picker does not wait for it.
    seedAgent({ model: "opus" } as Partial<Agent>);
    mountLive();
    expect(modelSelector().awaitsFooterChoice("claude", "sonnet")).toBe(false);
  });

  it("falls back to the agent's own preset flag when presets cannot be read", () => {
    h.presetPermissionDenied = true;
    seedAgent({ hasSelectedModelPreset: true } as Partial<Agent>);
    mountLive();

    expect(h.presetContextInput).toMatchObject({ enabled: false });
    expect(modelSelector().modelPresets).toMatchObject({
      supported: false,
      permissionDenied: true,
      presetActive: true,
      selectionKnown: true,
    });
    expect(commandCenter().controls.models.selectedModelId).toBeNull();
  });
});

function draftProps(
  overrides: Partial<ComponentProps<typeof DraftAgentControls>> = {},
): ComponentProps<typeof DraftAgentControls> {
  return {
    selectedProvider: "claude",
    providerDefinitions: [],
    modeOptions: [],
    selectedMode: "",
    onSelectMode: vi.fn(),
    selectedModel: "sonnet",
    onSelectModel: vi.fn(),
    isAllModelsLoading: false,
    onSelectProviderAndModel: vi.fn(),
    onApplyAgentProfile: vi.fn(),
    modelSelectorProviders: [{ id: "claude" }, { id: "codex" }] as never,
    thinkingOptions: [
      { id: "off", label: "off" },
      { id: "max", label: "max" },
    ],
    selectedThinkingOptionId: "",
    onSelectThinkingOption: vi.fn(),
    features: [],
    onSetFeature: vi.fn(),
    ...overrides,
  };
}

describe("DraftAgentControls", () => {
  it("submits the saved environment ID from the CodexCloud draft", () => {
    const props = draftProps({
      selectedProvider: "codex-cloud",
      cloudEnvironmentEditor: { initialValue: "", close: vi.fn() },
    });
    render(<DraftAgentControls {...props} />);
    fireEvent.click(screen.getByTestId("save-environment"));
    expect(props.onSetFeature).toHaveBeenCalledWith("environmentId", "env_42");
  });

  it("lets a draft switch provider along with the model and offers every provider's profiles", () => {
    const props = draftProps({ modelSelectorServerId: SERVER });
    render(<DraftAgentControls {...props} />);

    modelSelector().onSelect("codex", "gpt");

    expect(props.onSelectProviderAndModel).toHaveBeenCalledWith("codex", "gpt");
    expect(props.onSelectModel).not.toHaveBeenCalled();
    expect(h.profilesInput).toMatchObject({
      serverId: SERVER,
      availableProviders: ["claude", "codex"],
      target: { kind: "draft", controls: { applyProfile: props.onApplyAgentProfile } },
    });
    expect(modelSelector().modelPresets).toBeUndefined();
  });

  it("only changes the model within the current provider when it cannot switch provider", () => {
    const props = draftProps({ onSelectProviderAndModel: undefined });
    render(<DraftAgentControls {...props} />);

    modelSelector().onSelect("codex", "gpt");
    expect(props.onSelectModel).not.toHaveBeenCalled();

    modelSelector().onSelect("claude", "opus");
    expect(props.onSelectModel).toHaveBeenCalledWith("opus");
  });

  it("keeps the picker open for the level of a model picked from any provider it can switch to", () => {
    const levels = [
      { id: "low", label: "Low" },
      { id: "high", label: "High" },
    ];
    const modelSelectorProviders = [
      { id: "claude", modelDefinitions: [{ id: "sonnet", thinkingOptions: levels }] },
      {
        id: "codex",
        modelDefinitions: [
          { id: "gpt", thinkingOptions: levels },
          { id: "mini", thinkingOptions: [levels[0]] },
        ],
      },
    ] as never;
    const view = render(<DraftAgentControls {...draftProps({ modelSelectorProviders })} />);

    expect(modelSelector().awaitsFooterChoice("codex", "gpt")).toBe(true);
    // One level leaves nothing to choose, and neither does the model already selected.
    expect(modelSelector().awaitsFooterChoice("codex", "mini")).toBe(false);
    expect(modelSelector().awaitsFooterChoice("claude", "sonnet")).toBe(false);

    // A draft fixed to its provider ignores another provider's model, so nothing is awaited.
    view.rerender(
      <DraftAgentControls
        {...draftProps({ modelSelectorProviders, onSelectProviderAndModel: undefined })}
      />,
    );
    expect(modelSelector().awaitsFooterChoice("codex", "gpt")).toBe(false);
  });

  it("defaults the thinking level to the first option and reports the user's pick", () => {
    const props = draftProps();
    render(<DraftAgentControls {...props} />);
    const row = screen.getByTestId("agent-thinking-selector");
    expect(row.getAttribute("aria-label")).toBe("Select thinking option (Off)");
    expect(modelSelector()).toMatchObject({ triggerDetail: "Off" });
    expect(screen.getByTestId("agent-thinking-option-off").getAttribute("aria-selected")).toBe(
      "true",
    );

    fireEvent.click(screen.getByTestId("agent-thinking-option-max"));

    expect(props.onSelectThinkingOption).toHaveBeenCalledWith("max");
  });

  it("keeps a separate thinking menu when there is no model picker to put it in", () => {
    const props = draftProps({ onSelectModel: undefined as never });
    render(<DraftAgentControls {...props} />);

    fireEvent.click(screen.getByTestId("agent-thinking-selector"));
    expect(screen.getByTestId("combobox").getAttribute("data-value")).toBe("off");
    fireEvent.click(screen.getByText("Max"));

    expect(props.onSelectThinkingOption).toHaveBeenCalledWith("max");
  });

  it("passes the draft's preset controls through and shows its mode control", () => {
    const onApplyModelPreset = vi.fn();
    const props = draftProps({
      onApplyModelPreset,
      selectedModelPreset: { provider: "claude", name: "Work", source: "project" },
      supportsModelPresetSelection: true,
      modelPresetPending: true,
      modelSelectorCwd: "/repo",
      modeOptions: [{ id: "plan", label: "Plan" }],
      selectedMode: "plan",
    });
    render(<DraftAgentControls {...props} />);

    expect(modelSelector().modelPresets).toMatchObject({
      cwd: "/repo",
      supported: true,
      selectionKnown: false,
      apply: onApplyModelPreset,
    });
    expect(screen.getByTestId("mode-control").getAttribute("data-provider")).toBe("claude");
    expect(screen.getByTestId("agent-thinking-selector").getAttribute("aria-disabled")).toBe(
      "true",
    );
  });

  it("renders nothing when the draft has no control to offer", () => {
    const view = render(
      <DraftAgentControls
        {...draftProps({
          onSelectModel: undefined as never,
          thinkingOptions: [],
          features: [],
        })}
      />,
    );

    expect(view.container.childElementCount).toBe(0);
  });

  it("leaves a toggle feature inert when the host gave no way to set it", () => {
    render(<DraftAgentControls {...draftProps({ features: [TOGGLE], onSetFeature: undefined })} />);

    const toggle = screen.getByTestId("agent-feature-web_search");
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
  });
});

describe("DraftAgentControls in the compact sheet", () => {
  interface SheetProps {
    thinkingLabel: string | null;
    canSwitchProvider: boolean;
    onSelect: (provider: string, modelId: string) => void;
  }

  it("selects provider and model together from the sheet, or just the model when it cannot switch", () => {
    const props = draftProps({ isCompactLayout: true });
    const view = render(<DraftAgentControls {...props} />);
    const sheet = () => h.modelSheet as SheetProps;
    expect(sheet().thinkingLabel).toBe("Off");
    expect(sheet().canSwitchProvider).toBe(true);

    sheet().onSelect("codex", "gpt");
    expect(props.onSelectProviderAndModel).toHaveBeenCalledWith("codex", "gpt");

    const fixed = draftProps({ isCompactLayout: true, onSelectProviderAndModel: undefined });
    view.rerender(<DraftAgentControls {...fixed} />);
    expect(sheet().canSwitchProvider).toBe(false);
    sheet().onSelect("codex", "gpt");
    expect(fixed.onSelectModel).toHaveBeenCalledWith("gpt");
  });

  it("picks a thinking level on its own page and returns to the controls", async () => {
    const props = draftProps({
      isCompactLayout: true,
      modeOptions: [{ id: "plan", label: "Plan" }],
      selectedMode: "plan",
    });
    render(<DraftAgentControls {...props} />);
    expect(screen.getByTestId("mode-control").getAttribute("data-surface")).toBe("sheet");

    fireEvent.click(screen.getByTestId("agent-controls-thinking"));
    expect(screen.getByTestId("combobox").getAttribute("data-title")).toBe("Thinking");
    fireEvent.click(screen.getByText("Max"));

    expect(props.onSelectThinkingOption).toHaveBeenCalledWith("max");
    await waitFor(() => expect(screen.queryByTestId("combobox")).toBeNull());

    fireEvent.click(screen.getByTestId("agent-controls-thinking"));
    fireEvent.click(screen.getByTestId("combobox-dismiss"));
    expect(screen.queryByTestId("combobox")).toBeNull();
  });

  it("has no sheet when the draft cannot choose a model", () => {
    render(
      <DraftAgentControls
        {...draftProps({ isCompactLayout: true, onSelectModel: undefined as never })}
      />,
    );

    expect(screen.queryByTestId("compact-model-sheet")).toBeNull();
  });
});
