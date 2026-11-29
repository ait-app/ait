/** @vitest-environment jsdom */
import type { ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import type { AgentProfile } from "@ait/protocol/messages";
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { AgentProfilesSection } from "./agent-profiles-section";

const store = vi.hoisted(() => ({
  config: null as { agentProfiles?: unknown[] } | null,
  patchConfig: vi.fn(async (_patch: { agentProfiles: unknown[] }) => undefined),
  features: undefined as Record<string, boolean> | undefined,
  entries: undefined as unknown[] | undefined,
  connected: true,
  routerPush: vi.fn(),
  confirmDialog: vi.fn(),
  showAlert: vi.fn(),
}));

vi.mock("expo-router", () => ({ router: { push: store.routerPush } }));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: store.config, patchConfig: store.patchConfig }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({ sessions: { h1: { serverInfo: { features: store.features } } } }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: store.entries }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => store.connected,
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: store.confirmDialog }));
vi.mock("@/utils/show-alert", () => ({ showAlert: store.showAlert }));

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

const review: AgentProfile = {
  id: "review",
  name: "Reviewer",
  provider: "claude",
  model: "claude-opus-5",
  modeId: "plan",
  thinkingOptionId: "think",
  featureValues: { fast: true },
  notes: "Use for careful code review.",
};
const quick: AgentProfile = { id: "quick", name: "Quick fix", provider: "claude" };
const legacy: AgentProfile = {
  id: "legacy",
  name: "Legacy",
  provider: "codex",
  model: "gpt-old",
  featureValues: { a: 1, b: 2 },
};

function rowIds(): string[] {
  return Array.from(document.querySelectorAll('[data-testid^="agent-profile-row-"]'), (row) =>
    (row.getAttribute("data-testid") ?? "").replace("agent-profile-row-", ""),
  );
}

function summary(id: string): string {
  const row = screen.getByTestId(`agent-profile-row-${id}`);
  return row.textContent ?? "";
}

async function press(testID: string) {
  await act(async () => {
    fireEvent.click(screen.getByTestId(testID));
  });
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  store.config = { agentProfiles: [review, quick, legacy] };
  store.features = { agentProfiles: true, agentConfigApply: true };
  store.entries = [CLAUDE];
  store.connected = true;
  store.patchConfig.mockReset().mockResolvedValue(undefined);
  store.routerPush.mockReset();
  store.confirmDialog.mockReset().mockResolvedValue(true);
  store.showAlert.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AgentProfilesSection", () => {
  it("summarises each profile with the host's labels and flags values the host no longer offers", () => {
    render(<AgentProfilesSection serverId="h1" />);

    expect(rowIds()).toEqual(["review", "quick", "legacy"]);
    expect(summary("review")).toContain("Claude Code · Opus 5 · Plan · Think · 1 feature");
    expect(screen.getByTestId("agent-profile-notes-review").textContent).toBe(
      "Use for careful code review.",
    );
    expect(screen.queryByTestId("agent-profile-unresolved-review")).toBeNull();
    expect(summary("quick")).toBe("Quick fixClaude Code");
    expect(screen.queryByTestId("agent-profile-notes-quick")).toBeNull();

    // The stored provider is absent from the loaded catalog: its raw id is shown and marked.
    expect(summary("legacy")).toContain("codex · gpt-old · 2 features");
    expect(screen.getByTestId("agent-profile-tag-unresolved-provider").textContent).toBe("codex");
    expect(screen.getByTestId("agent-profile-unresolved-legacy").textContent).toBe(
      "Not offered by this host",
    );
  });

  it("marks a model, mode and effort the provider dropped, but nothing before the catalog loads", () => {
    store.config = {
      agentProfiles: [
        { ...review, id: "stale-model", model: "claude-retired" },
        { ...review, id: "stale-rest", modeId: "yolo", thinkingOptionId: "ultra" },
      ],
    };
    const view = render(<AgentProfilesSection serverId="h1" />);

    const staleModel = screen.getByTestId("agent-profile-row-stale-model");
    expect(
      Array.from(
        staleModel.querySelectorAll('[data-testid^="agent-profile-tag-unresolved-"]'),
        (tag) => tag.getAttribute("data-testid"),
      ),
    ).toEqual(["agent-profile-tag-unresolved-model"]);
    const staleRest = screen.getByTestId("agent-profile-row-stale-rest");
    expect(
      Array.from(
        staleRest.querySelectorAll('[data-testid^="agent-profile-tag-unresolved-"]'),
        (tag) => tag.getAttribute("data-testid"),
      ),
    ).toEqual(["agent-profile-tag-unresolved-mode", "agent-profile-tag-unresolved-thinking"]);

    store.entries = undefined;
    view.rerender(<AgentProfilesSection serverId="h1" />);
    expect(document.querySelectorAll('[data-testid^="agent-profile-tag-unresolved-"]').length).toBe(
      0,
    );
    expect(summary("stale-model")).toContain("claude · claude-retired · plan");
  });

  it("moves a profile up or down by saving the reordered list", async () => {
    render(<AgentProfilesSection serverId="h1" />);

    await press("agent-profile-move-down-review");
    expect(store.patchConfig).toHaveBeenLastCalledWith({ agentProfiles: [quick, review, legacy] });

    await press("agent-profile-move-up-legacy");
    expect(store.patchConfig).toHaveBeenLastCalledWith({ agentProfiles: [review, legacy, quick] });
    expect(store.showAlert).not.toHaveBeenCalled();
  });

  it("cannot move the first profile up or the last one down", async () => {
    render(<AgentProfilesSection serverId="h1" />);

    const up = screen.getByTestId("agent-profile-move-up-review");
    const down = screen.getByTestId("agent-profile-move-down-legacy");
    expect(up.getAttribute("aria-disabled")).toBe("true");
    expect(down.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen.getByTestId("agent-profile-move-up-quick").getAttribute("aria-disabled"),
    ).not.toBe("true");
    await press("agent-profile-move-up-review");
    await press("agent-profile-move-down-legacy");
    expect(store.patchConfig).not.toHaveBeenCalled();
  });

  it("alerts when a reorder cannot be saved", async () => {
    store.patchConfig.mockRejectedValue(new Error("daemon rejected the config"));
    render(<AgentProfilesSection serverId="h1" />);

    await press("agent-profile-move-down-review");

    await waitFor(() =>
      expect(store.showAlert).toHaveBeenCalledWith("Unable to save", "daemon rejected the config"),
    );
  });

  it("removes a profile only after the user confirms it by name", async () => {
    store.confirmDialog.mockResolvedValueOnce(false);
    render(<AgentProfilesSection serverId="h1" />);

    await press("agent-profile-remove-quick");
    expect(store.confirmDialog).toHaveBeenCalledWith({
      title: "Remove profile?",
      message: 'Remove "Quick fix"?',
      confirmLabel: "Remove",
      cancelLabel: "Cancel",
      destructive: true,
    });
    expect(store.patchConfig).not.toHaveBeenCalled();

    await press("agent-profile-remove-quick");
    await waitFor(() =>
      expect(store.patchConfig).toHaveBeenCalledWith({ agentProfiles: [review, legacy] }),
    );
  });

  it("alerts when a removal cannot be saved", async () => {
    store.patchConfig.mockRejectedValue("offline");
    render(<AgentProfilesSection serverId="h1" />);

    await press("agent-profile-remove-quick");

    await waitFor(() => expect(store.showAlert).toHaveBeenCalledWith("Unable to save", "offline"));
  });

  it("opens the create and edit pages for this host", async () => {
    render(<AgentProfilesSection serverId="h1" />);

    await press("agent-profiles-add-button");
    expect(store.routerPush).toHaveBeenLastCalledWith("/settings/hosts/h1/agent-profiles/create");

    await press("agent-profile-edit-legacy");
    expect(store.routerPush).toHaveBeenLastCalledWith(
      "/settings/hosts/h1/agent-profiles/edit/legacy",
    );
  });

  it("invites a first profile when the host has none, and waits while the config loads", async () => {
    store.config = {};
    const view = render(<AgentProfilesSection serverId="h1" />);
    expect(screen.getByTestId("agent-profiles-empty").textContent).toBe(
      "No profiles yet. Add one to start agents from a saved provider and model.",
    );
    await act(async () => {
      fireEvent.click(screen.getByText("New profile"));
    });
    expect(store.routerPush).toHaveBeenCalledWith("/settings/hosts/h1/agent-profiles/create");

    store.config = null;
    view.rerender(<AgentProfilesSection serverId="h1" />);
    expect(screen.getByTestId("agent-profiles-add-button").getAttribute("aria-disabled")).toBe(
      "true",
    );
  });

  it.each([
    [
      "disconnected",
      false,
      { agentProfiles: true, agentConfigApply: true },
      "Connect to this host to manage agent profiles",
    ],
    [
      "missing the apply capability",
      true,
      { agentProfiles: true },
      "This host runs a daemon that does not support agent profiles yet",
    ],
  ])(
    "explains a host that is %s instead of listing profiles",
    (_name, connected, features, message) => {
      store.connected = connected;
      store.features = features;
      render(<AgentProfilesSection serverId="h1" />);

      expect(screen.getByTestId("agent-profiles-unavailable").textContent).toBe(message);
      expect(screen.queryByTestId("agent-profiles-card")).toBeNull();
      expect(screen.queryByTestId("agent-profiles-add-button")).toBeNull();
    },
  );
});
