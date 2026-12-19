/** @vitest-environment jsdom */
import type { AgentFeature, ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import React, { useEffect } from "react";
import type { AgentProfile } from "@ait/protocol/messages";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { AgentProfileEditPage } from "./agent-profile-edit-page";

const store = vi.hoisted(() => ({
  profiles: null as AgentProfile[] | null,
  isSupported: true,
  saveProfiles: vi.fn(async (_next: AgentProfile[]) => {}),
  entries: undefined as ProviderSnapshotEntry[] | undefined,
  features: undefined as AgentFeature[] | undefined,
}));

vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
// The shared stub lacks some of the icons the appearance grid draws.
vi.mock("lucide-react-native", async (importOriginal) => {
  const StubIcon = () => null;
  return {
    ...(await importOriginal<typeof import("lucide-react-native")>()),
    // Drawn so a test can see which colour swatch carries the selection mark.
    Check: () => <span data-icon="check" />,
    Boxes: StubIcon,
    Bug: StubIcon,
    Compass: StubIcon,
    Database: StubIcon,
    Feather: StubIcon,
    FlaskConical: StubIcon,
    Microscope: StubIcon,
    Package: StubIcon,
    Palette: StubIcon,
    Rocket: StubIcon,
    Sparkles: StubIcon,
    TestTube: StubIcon,
  };
});
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    testID,
  }: {
    value: boolean;
    onValueChange: (value: boolean) => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <input
      type="checkbox"
      data-testid={testID}
      checked={value}
      disabled={disabled}
      onChange={() => onValueChange(!value)}
    />
  ),
}));
vi.mock("../internal/use-agent-profiles", () => ({
  useAgentProfiles: () => ({
    profiles: store.profiles,
    isSupported: store.isSupported,
    saveProfiles: store.saveProfiles,
  }),
}));
vi.mock("../internal/use-profile-form-inputs", () => ({
  useAgentProfileFormCatalog: ({
    model,
  }: {
    model: { applyProviderCatalog: (e: ProviderSnapshotEntry[]) => void };
  }) => {
    // Mirror the real hook: the catalog lands after mount, not mid-render.
    useEffect(() => {
      if (store.entries) {
        model.applyProviderCatalog(store.entries);
      }
    }, [model]);
    return { entries: store.entries, error: null, refetchIfStale: vi.fn() };
  },
  useAgentProfileFormFeatures: ({
    model,
    state,
  }: {
    model: { applyFeatures: (requestKey: string, features: AgentFeature[]) => void };
    state: { featureRequestKey: string | null };
  }) => {
    // Mirror the real hook: features land for the request the form is currently asking about.
    const requestKey = state.featureRequestKey;
    useEffect(() => {
      if (store.features && requestKey) {
        model.applyFeatures(requestKey, store.features);
      }
    }, [model, requestKey]);
  },
}));

const CLAUDE: ProviderSnapshotEntry = {
  provider: "claude",
  status: "ready",
  enabled: true,
  label: "Claude Code",
  defaultModeId: "plan",
  modes: [{ id: "plan", label: "Plan" }],
  models: [
    {
      provider: "claude",
      id: "claude-opus-5",
      label: "Opus 5",
      isDefault: true,
      thinkingOptions: [{ id: "think", label: "Think" }],
    },
  ],
};

const STORED: AgentProfile = {
  id: "p1",
  name: "UI work",
  provider: "claude",
  model: "claude-opus-5",
  // Passthrough data a newer client wrote; this editor must not interpret it.
  futureSetting: { nested: ["keep", 42] },
};

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  store.profiles = [{ ...STORED }];
  store.isSupported = true;
  store.entries = [CLAUDE];
  store.features = undefined;
  store.saveProfiles.mockClear();
});
afterEach(cleanup);

function renderEdit(profileId: string | null = "p1", onDone = vi.fn()) {
  const view = render(<AgentProfileEditPage serverId="h1" profileId={profileId} onDone={onDone} />);
  return { ...view, onDone };
}

function isMarkedSelected(colorCell: HTMLElement): boolean {
  return colorCell.querySelector('[data-icon="check"]') !== null;
}

describe("AgentProfileEditPage", () => {
  it("keeps passthrough fields when a save clears an owned field", async () => {
    const { getByTestId } = renderEdit();
    await waitFor(() => expect(getByTestId("agent-profile-edit-page")).toBeTruthy());

    // Clear the stored model through the explicit blank row.
    fireEvent.click(getByTestId("agent-profile-model-trigger"));
    fireEvent.click(await waitFor(() => getByTestId("agent-profile-leave-unchanged-option")));
    fireEvent.click(getByTestId("agent-profile-save-button"));

    await waitFor(() => expect(store.saveProfiles).toHaveBeenCalledTimes(1));
    const saved = store.saveProfiles.mock.calls[0][0] as AgentProfile[];
    expect(saved).toHaveLength(1);
    expect(saved[0].id).toBe("p1");
    expect(saved[0].model).toBeUndefined();
    expect(saved[0].futureSetting).toEqual({ nested: ["keep", 42] });
    expect(saved[0].name).toBe("UI work");
  });

  it("keeps other profiles untouched when editing one", async () => {
    const other: AgentProfile = { id: "p2", name: "Other", provider: "claude", otherFuture: true };
    store.profiles = [{ ...STORED }, other];
    const { getByTestId } = renderEdit();
    await waitFor(() => expect(getByTestId("agent-profile-edit-page")).toBeTruthy());

    fireEvent.change(getByTestId("agent-profile-name-input"), { target: { value: "Renamed" } });
    fireEvent.click(getByTestId("agent-profile-save-button"));

    await waitFor(() => expect(store.saveProfiles).toHaveBeenCalledTimes(1));
    const saved = store.saveProfiles.mock.calls[0][0] as AgentProfile[];
    expect(saved[1]).toEqual(other);
    expect(saved[0].name).toBe("Renamed");
    expect(saved[0].futureSetting).toEqual({ nested: ["keep", 42] });
  });

  it("reports a missing profile without writing", async () => {
    const { getByTestId } = renderEdit("does-not-exist");
    await waitFor(() => expect(getByTestId("agent-profile-edit-missing")).toBeTruthy());
    expect(getByTestId("agent-profile-edit-missing").textContent).toBe("Profile not found");
    expect(store.saveProfiles).not.toHaveBeenCalled();
  });

  it("waits for the config in both modes before rendering a form", () => {
    store.profiles = null;
    const edit = renderEdit("p1");
    expect(edit.queryByTestId("agent-profile-edit-page")).toBeNull();
    edit.unmount();
    const create = renderEdit(null);
    expect(create.queryByTestId("agent-profile-edit-page")).toBeNull();
    expect(store.saveProfiles).not.toHaveBeenCalled();
  });

  it("shows an unsupported host card instead of the form", () => {
    store.isSupported = false;
    const { getByTestId } = renderEdit();
    expect(getByTestId("agent-profile-edit-unavailable")).toBeTruthy();
  });

  it("marks a stored model the catalog does not offer as unresolved and keeps it on save", async () => {
    store.profiles = [{ ...STORED, model: "claude-retired-3" }];
    const { getByTestId } = renderEdit();
    await waitFor(() => expect(getByTestId("agent-profile-edit-page")).toBeTruthy());

    // The trigger reads the raw id and says the host does not offer it.
    const trigger = getByTestId("agent-profile-model-trigger");
    await waitFor(() =>
      expect(trigger.getAttribute("aria-label")).toBe("Model (claude-retired-3)"),
    );
    expect(getByTestId("agent-profile-model-field").textContent).toContain(
      "Not offered by this host",
    );

    // The stored id has its own option row, so opening the field cannot land
    // on the blank row and erase the value with one keystroke.
    fireEvent.click(trigger);
    const keptOption = await waitFor(() => getByTestId("agent-profile-unresolved-option"));
    expect(keptOption.textContent).toContain("claude-retired-3");
    fireEvent.click(keptOption);
    fireEvent.click(getByTestId("agent-profile-save-button"));

    await waitFor(() => expect(store.saveProfiles).toHaveBeenCalledTimes(1));
    const saved = store.saveProfiles.mock.calls[0][0] as AgentProfile[];
    expect(saved[0].model).toBe("claude-retired-3");
    expect(saved[0].futureSetting).toEqual({ nested: ["keep", 42] });
  });

  it("offers leave-unchanged rows for omitted fields and keeps them omitted on save", async () => {
    store.profiles = [{ id: "p1", name: "Bare", provider: "claude" }];
    const { getByTestId } = renderEdit();
    await waitFor(() => expect(getByTestId("agent-profile-edit-page")).toBeTruthy());

    fireEvent.click(getByTestId("agent-profile-model-trigger"));
    const unset = await waitFor(() => getByTestId("agent-profile-leave-unchanged-option"));
    expect(unset.textContent).toContain("Leave unchanged");
    fireEvent.click(unset);
    fireEvent.click(getByTestId("agent-profile-save-button"));

    await waitFor(() => expect(store.saveProfiles).toHaveBeenCalledTimes(1));
    const saved = store.saveProfiles.mock.calls[0][0] as AgentProfile[];
    expect(saved[0].model).toBeUndefined();
    expect(saved[0].modeId).toBeUndefined();
    expect(saved[0].thinkingOptionId).toBeUndefined();
  });

  it("stores the chosen colour and icon, keeping the picker open until an icon is picked", async () => {
    const { getByTestId, queryByTestId } = renderEdit();
    await waitFor(() => expect(getByTestId("agent-profile-edit-page")).toBeTruthy());
    const trigger = getByTestId("agent-profile-icon-trigger");
    expect(trigger.getAttribute("aria-label")).toBe("Icon (Default)");
    expect(queryByTestId("agent-profile-appearance-picker")).toBeNull();

    fireEvent.click(trigger);
    await waitFor(() => expect(getByTestId("agent-profile-appearance-picker")).toBeTruthy());
    expect(isMarkedSelected(getByTestId("agent-profile-color-cell-none"))).toBe(true);
    expect(isMarkedSelected(getByTestId("agent-profile-color-cell-sky"))).toBe(false);

    // Colour is still part of choosing, so the picker stays up and redraws around it.
    fireEvent.click(getByTestId("agent-profile-color-cell-sky"));
    await waitFor(() => expect(trigger.getAttribute("aria-label")).toBe("Icon (Sky)"));
    expect(getByTestId("agent-profile-appearance-picker")).toBeTruthy();
    expect(isMarkedSelected(getByTestId("agent-profile-color-cell-sky"))).toBe(true);
    expect(isMarkedSelected(getByTestId("agent-profile-color-cell-none"))).toBe(false);

    // The icon is the last decision: it commits and closes.
    fireEvent.click(getByTestId("agent-profile-icon-cell-bug"));
    await waitFor(() => expect(queryByTestId("agent-profile-appearance-picker")).toBeNull());
    fireEvent.click(getByTestId("agent-profile-save-button"));

    await waitFor(() => expect(store.saveProfiles).toHaveBeenCalledTimes(1));
    const saved = store.saveProfiles.mock.calls[0][0] as AgentProfile[];
    expect(saved[0].icon).toBe("bug");
    expect(saved[0].color).toBe("sky");
  });

  it("clears a stored colour and icon back to the default glyph", async () => {
    store.profiles = [{ ...STORED, icon: "bug", color: "sky" }];
    const { getByTestId, queryByTestId } = renderEdit();
    await waitFor(() => expect(getByTestId("agent-profile-edit-page")).toBeTruthy());

    fireEvent.click(getByTestId("agent-profile-icon-trigger"));
    await waitFor(() => expect(getByTestId("agent-profile-appearance-picker")).toBeTruthy());
    expect(isMarkedSelected(getByTestId("agent-profile-color-cell-sky"))).toBe(true);
    fireEvent.click(getByTestId("agent-profile-color-cell-none"));
    fireEvent.click(getByTestId("agent-profile-icon-cell-default"));
    await waitFor(() => expect(queryByTestId("agent-profile-appearance-picker")).toBeNull());
    fireEvent.click(getByTestId("agent-profile-save-button"));

    await waitFor(() => expect(store.saveProfiles).toHaveBeenCalledTimes(1));
    const saved = store.saveProfiles.mock.calls[0][0] as AgentProfile[];
    expect(saved[0].icon).toBeUndefined();
    expect(saved[0].color).toBeUndefined();
  });

  it("saves the provider features the user switches on and selects", async () => {
    store.features = [
      {
        type: "toggle",
        id: "web-search",
        label: "Web search",
        description: "Let the agent search the web.",
        value: false,
      },
      {
        type: "select",
        id: "sandbox",
        label: "Sandbox",
        description: "Where commands run.",
        value: null,
        options: [
          { id: "workspace", label: "Workspace only" },
          { id: "full", label: "Full access", description: "No restrictions." },
        ],
      },
    ];
    const { getByTestId } = renderEdit();
    await waitFor(() => expect(getByTestId("agent-profile-features-card")).toBeTruthy());

    const toggleRow = getByTestId("agent-profile-feature-row-web-search");
    expect(toggleRow.textContent).toContain("Web search");
    expect(toggleRow.textContent).toContain("Let the agent search the web.");
    fireEvent.click(getByTestId("agent-profile-feature-switch-web-search"));

    expect(getByTestId("agent-profile-feature-field-sandbox").textContent).toContain(
      "Where commands run.",
    );
    fireEvent.click(getByTestId("agent-profile-feature-trigger-sandbox"));
    const fullAccess = await waitFor(() =>
      getByTestId("agent-profile-feature-option-sandbox-full"),
    );
    expect(fullAccess.textContent).toContain("No restrictions.");
    fireEvent.click(fullAccess);
    await waitFor(() =>
      expect(getByTestId("agent-profile-feature-trigger-sandbox").textContent).toContain(
        "Full access",
      ),
    );
    fireEvent.click(getByTestId("agent-profile-save-button"));

    await waitFor(() => expect(store.saveProfiles).toHaveBeenCalledTimes(1));
    const saved = store.saveProfiles.mock.calls[0][0] as AgentProfile[];
    expect(saved[0].featureValues).toEqual({ "web-search": true, sandbox: "full" });
  });

  it("shows stored feature values and lets a switched-on feature be turned off again", async () => {
    store.profiles = [{ ...STORED, featureValues: { "web-search": true, sandbox: "workspace" } }];
    store.features = [
      { type: "toggle", id: "web-search", label: "Web search", value: false },
      {
        type: "select",
        id: "sandbox",
        label: "Sandbox",
        value: null,
        options: [{ id: "workspace", label: "Workspace only" }],
      },
    ];
    const { getByTestId } = renderEdit();
    await waitFor(() => expect(getByTestId("agent-profile-features-card")).toBeTruthy());

    const toggle = getByTestId("agent-profile-feature-switch-web-search") as HTMLInputElement;
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(getByTestId("agent-profile-feature-trigger-sandbox").textContent).toContain(
      "Workspace only",
    );
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(false));
    fireEvent.click(getByTestId("agent-profile-save-button"));

    await waitFor(() => expect(store.saveProfiles).toHaveBeenCalledTimes(1));
    const saved = store.saveProfiles.mock.calls[0][0] as AgentProfile[];
    expect(saved[0].featureValues).toEqual({ "web-search": false, sandbox: "workspace" });
  });

  it("offers a role model at each of its efforts and saves the one picked", async () => {
    store.profiles = [{ ...STORED, featureValues: { "modelRole.task": "test/model:high" } }];
    store.features = [
      {
        type: "select",
        id: "modelRole.task",
        label: "Task model (task)",
        value: "native",
        options: [
          { id: "native", label: "Native" },
          {
            id: "test/model",
            label: "Model · test/model",
            metadata: { efforts: ["low", "high"] },
          },
        ],
      },
    ];
    const { getByTestId } = renderEdit();
    await waitFor(() => expect(getByTestId("agent-profile-features-card")).toBeTruthy());

    const trigger = getByTestId("agent-profile-feature-trigger-modelRole.task");
    await waitFor(() => expect(trigger.textContent).toContain("Model · test/model (high)"));
    fireEvent.click(trigger);
    fireEvent.click(
      await waitFor(() =>
        getByTestId("agent-profile-feature-option-modelRole.task-test/model:low"),
      ),
    );
    fireEvent.click(getByTestId("agent-profile-save-button"));

    await waitFor(() => expect(store.saveProfiles).toHaveBeenCalledTimes(1));
    const saved = store.saveProfiles.mock.calls[0][0] as AgentProfile[];
    expect(saved[0].featureValues).toEqual({ "modelRole.task": "test/model:low" });
  });
});

describe("AgentProfileEditPage choices and failures", () => {
  const CODEX: ProviderSnapshotEntry = {
    provider: "codex",
    status: "ready",
    enabled: true,
    label: "Codex",
    models: [{ provider: "codex", id: "gpt-6", label: "GPT 6", isDefault: true }],
  };

  it("saves the mode and thinking level the user picks", async () => {
    const { getByTestId } = renderEdit();
    await waitFor(() => expect(getByTestId("agent-profile-mode-trigger")).toBeTruthy());

    fireEvent.click(getByTestId("agent-profile-mode-trigger"));
    fireEvent.click(await waitFor(() => getByTestId("agent-profile-mode-option-plan")));
    fireEvent.click(getByTestId("agent-profile-thinking-trigger"));
    fireEvent.click(await waitFor(() => getByTestId("agent-profile-thinking-option-think")));
    fireEvent.click(getByTestId("agent-profile-save-button"));

    await waitFor(() => expect(store.saveProfiles).toHaveBeenCalledTimes(1));
    const saved = store.saveProfiles.mock.calls[0][0] as AgentProfile[];
    expect(saved[0]).toMatchObject({ modeId: "plan", thinkingOptionId: "think" });
  });

  it("switches the provider and saves the new provider", async () => {
    store.entries = [CLAUDE, CODEX];
    const { getByTestId } = renderEdit();
    await waitFor(() => expect(getByTestId("agent-profile-provider-trigger")).toBeTruthy());

    fireEvent.click(getByTestId("agent-profile-provider-trigger"));
    fireEvent.click(await waitFor(() => getByTestId("agent-profile-provider-option-codex")));
    fireEvent.click(getByTestId("agent-profile-save-button"));

    await waitFor(() => expect(store.saveProfiles).toHaveBeenCalledTimes(1));
    const saved = store.saveProfiles.mock.calls[0][0] as AgentProfile[];
    expect(saved[0].provider).toBe("codex");
  });

  it("shows a failed save and stays open, then closes on cancel", async () => {
    store.saveProfiles.mockRejectedValueOnce(new Error("Host rejected the profile"));
    const { getByTestId, onDone } = renderEdit();
    await waitFor(() => expect(getByTestId("agent-profile-edit-page")).toBeTruthy());

    fireEvent.click(getByTestId("agent-profile-save-button"));
    await waitFor(() =>
      expect(getByTestId("agent-profile-submit-error").textContent).toBe(
        "Host rejected the profile",
      ),
    );
    expect(onDone).not.toHaveBeenCalled();

    fireEvent.click(getByTestId("agent-profile-cancel-button"));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(store.saveProfiles).toHaveBeenCalledTimes(1);
  });
});
