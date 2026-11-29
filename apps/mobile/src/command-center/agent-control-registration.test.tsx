/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentFeature, AgentMode } from "@ait/protocol/agent-types";
import type { AgentProviderDefinition } from "@ait/protocol/provider-manifest";
import { i18n } from "@/i18n/i18next";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";
import {
  useAgentControlCommandCenterActions,
  type AgentControlCommandCenterSource,
} from "./agent-control-registration";
import type { CommandCenterContribution } from "./contributions";
import { getCommandCenterIcon } from "./icon";
import { CommandCenterProvider, useCommandCenterContributions } from "./provider";

const mocks = vi.hoisted(() => ({ providerIconRequests: [] as string[] }));

vi.mock("@/components/provider-icons", () => ({
  getProviderIcon: (provider: string, serverId: string) => {
    mocks.providerIconRequests.push(`${serverId}:${provider}`);
    return function ProviderIcon({ size, color }: { size: number; color: string }) {
      return <i data-provider-icon={provider} data-size={size} data-color={color} />;
    };
  },
}));

const CLAUDE: ProviderSelectorProvider = {
  id: "claude",
  label: "Claude",
  modelSelection: {
    kind: "models",
    rows: [
      {
        favoriteKey: "claude:opus",
        provider: "claude",
        providerLabel: "Claude",
        modelId: "opus",
        modelLabel: "Opus",
        description: undefined,
      },
      {
        favoriteKey: "claude:sonnet",
        provider: "claude",
        providerLabel: "Claude",
        modelId: "sonnet",
        modelLabel: "Sonnet",
        description: undefined,
      },
    ],
  },
};
const MODES: AgentMode[] = [
  { id: "default", label: "Always ask" },
  { id: "acceptEdits", label: "Accept file edits" },
  { id: "plan", label: "Plan" },
];
const DEFINITIONS: AgentProviderDefinition[] = [
  { id: "claude", label: "Claude", description: "", defaultModeId: "acceptEdits", modes: [] },
];
const FAST: AgentFeature = { type: "toggle", id: "fast_mode", label: "Fast", value: false };

function controls(
  overrides: Partial<AgentControlCommandCenterSource> = {},
): AgentControlCommandCenterSource {
  return {
    serverId: "host",
    ownerKey: "agent-1",
    provider: "claude",
    providerDefinitions: DEFINITIONS,
    models: {
      providers: [CLAUDE],
      selectedProvider: "claude",
      selectedModelId: "opus",
      select: vi.fn(),
    },
    thinking: {
      options: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
      selectedId: "low",
      select: vi.fn(),
    },
    modes: { options: MODES, selectedId: "default", select: vi.fn() },
    features: { list: [FAST], set: vi.fn() },
    ...overrides,
  };
}

let published: readonly CommandCenterContribution[] = [];

function Registered(props: {
  controls: AgentControlCommandCenterSource;
  enabled?: boolean;
  sourceId?: string;
}) {
  useAgentControlCommandCenterActions({
    sourceId: props.sourceId ?? "agent-controls",
    enabled: props.enabled ?? true,
    controls: props.controls,
  });
  return null;
}

function Probe() {
  published = useCommandCenterContributions().contributions;
  return null;
}

function register(source: AgentControlCommandCenterSource, enabled = true) {
  return render(
    <CommandCenterProvider>
      <Registered controls={source} enabled={enabled} />
      <Probe />
    </CommandCenterProvider>,
  );
}

function choice(id: string) {
  const found = published.find((contribution) => contribution.id === `agent-controls:${id}`);
  if (!found || found.presentation.kind !== "choice") throw new Error(`No choice ${id}`);
  return { run: found.run, ...found.presentation };
}

function ids(group: string): string[] {
  return published
    .filter((contribution) => contribution.group === group)
    .map((contribution) => contribution.id.replace("agent-controls:", ""));
}

beforeEach(async () => {
  published = [];
  mocks.providerIconRequests = [];
  await i18n.changeLanguage("en");
});
afterEach(() => cleanup());

describe("useAgentControlCommandCenterActions", () => {
  it("offers each model under its provider and marks the one in use", () => {
    register(controls());
    expect(ids("models")).toEqual(["models:claude:opus", "models:claude:sonnet"]);
    expect(choice("models:claude:opus")).toMatchObject({
      path: ["Model", "Claude", "Opus"],
      selected: true,
      testId: "command-center-model-host:claude:opus",
    });
    expect(choice("models:claude:sonnet").selected).toBe(false);
  });

  it("switches model through the controls when another model is picked", () => {
    const source = controls();
    register(source);
    void choice("models:claude:sonnet").run();
    expect(source.models.select).toHaveBeenCalledExactlyOnceWith("claude", "sonnet");
  });

  it("draws a model with its provider's icon for this host", () => {
    register(controls());
    const Icon = choice("models:claude:opus").icon;
    if (!Icon) throw new Error("Model choice has no icon");
    const view = render(<Icon size={16} />);
    const icon = view.container.querySelector("[data-provider-icon]");
    expect(icon?.getAttribute("data-provider-icon")).toBe("claude");
    expect(icon?.getAttribute("data-size")).toBe("16");
    expect(icon?.getAttribute("data-color")).toBe("#666666");
    expect(mocks.providerIconRequests).toContain("host:claude");
  });

  it("offers thinking levels, access modes and toggles with translated group names", () => {
    const source = controls();
    register(source);
    expect(choice("thinking:high").path).toEqual(["Thinking", "High"]);
    expect(ids("modes")).toEqual(["modes:default", "modes:acceptEdits"]);
    expect(choice("modes:default")).toMatchObject({ path: ["Mode", "Always ask"], selected: true });
    expect(choice("fast-mode:on")).toMatchObject({ path: ["Fast", "On"], selected: false });
    expect(choice("fast-mode:off").selected).toBe(true);

    void choice("thinking:high").run();
    expect(source.thinking.select).toHaveBeenCalledExactlyOnceWith("high");
    void choice("fast-mode:on").run();
    expect(source.features.set).toHaveBeenCalledExactlyOnceWith("fast_mode", true);
  });

  it("turns Plan mode off into the provider's default mode", () => {
    const source = controls({ modes: { options: MODES, selectedId: "plan", select: vi.fn() } });
    register(source);
    expect(choice("plan-mode:on").selected).toBe(true);
    void choice("plan-mode:off").run();
    expect(source.modes?.select).toHaveBeenCalledExactlyOnceWith("acceptEdits");
  });

  it("falls back to the first non-planning mode when the provider has no definition", () => {
    const source = controls({
      providerDefinitions: [],
      modes: { options: MODES, selectedId: "plan", select: vi.fn() },
    });
    register(source);
    void choice("plan-mode:off").run();
    expect(source.modes?.select).toHaveBeenCalledExactlyOnceWith("default");
  });

  it("offers no mode or plan choices for controls without modes", () => {
    register(controls({ modes: undefined }));
    expect(ids("modes")).toEqual([]);
    expect(ids("plan-mode")).toEqual([]);
  });

  it("offers no feature toggles when the controls cannot change features", () => {
    register(controls({ features: { list: [FAST] } }));
    expect(ids("fast-mode")).toEqual([]);
  });

  it("tolerates controls whose option lists have not loaded", () => {
    register(
      controls({
        thinking: { options: undefined, selectedId: undefined, select: vi.fn() },
        features: { list: undefined, set: vi.fn() },
        models: {
          providers: [CLAUDE],
          selectedProvider: undefined,
          selectedModelId: undefined,
          select: vi.fn(),
        },
      }),
    );
    expect(ids("thinking")).toEqual([]);
    expect(ids("fast-mode")).toEqual([]);
    expect(choice("models:claude:opus").selected).toBe(false);
  });

  it("offers only models before a provider has been chosen", () => {
    register(controls({ provider: null }));
    expect(ids("models")).toHaveLength(2);
    expect(published.every((contribution) => contribution.group === "models")).toBe(true);
  });

  it("registers nothing while disabled", () => {
    register(controls(), false);
    expect(published).toEqual([]);
  });
});

describe("getCommandCenterIcon", () => {
  function Glyph({ size, color }: { size: number; color: string }) {
    return <i data-glyph data-size={size} data-color={color} />;
  }

  it("draws the icon at the row's size in the muted foreground color", () => {
    const Icon = getCommandCenterIcon(Glyph);
    const view = render(<Icon size={18} />);
    const glyph = view.container.querySelector("[data-glyph]");
    expect(glyph?.getAttribute("data-size")).toBe("18");
    expect(glyph?.getAttribute("data-color")).toBe("#666666");
  });

  it("returns the same adapter for the same icon, so rows keep a stable component identity", () => {
    function Other() {
      return null;
    }
    expect(getCommandCenterIcon(Glyph)).toBe(getCommandCenterIcon(Glyph));
    expect(getCommandCenterIcon(Other)).not.toBe(getCommandCenterIcon(Glyph));
  });
});
