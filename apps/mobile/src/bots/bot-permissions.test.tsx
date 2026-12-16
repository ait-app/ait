// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import type { BotPermissions } from "@ait/protocol/bot/types";
import type { Switch } from "@/components/ui/switch";
import type { SegmentedControl } from "@/components/ui/segmented-control";
import { BotPermissionFields } from "./bot-permissions";

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => {} },
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("./styles", () => ({ botPermissionStyles: {}, botStyles: {} }));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => null }));
vi.mock("@/stores/session-store", () => ({ useSessionStore: () => true }));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({ value, disabled, testID, onValueChange }: React.ComponentProps<typeof Switch>) => (
    <button
      role="switch"
      data-testid={testID}
      aria-checked={value}
      disabled={disabled}
      onClick={() => onValueChange?.(!value)}
    />
  ),
}));
vi.mock("@/components/ui/segmented-control", () => ({
  SegmentedControl: ({
    options,
    value,
    onValueChange,
    testID,
  }: React.ComponentProps<typeof SegmentedControl<string>>) => (
    <div data-testid={testID} data-value={value}>
      {options.map((option) => (
        <button
          key={option.value}
          data-testid={option.testID}
          disabled={option.disabled}
          aria-pressed={option.value === value}
          onClick={() => onValueChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  ),
}));
// Menus render their items inline so a test can pick one without opening a popover.
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuSeparator: () => null,
  DropdownMenuItem: ({
    children,
    selected,
    onSelect,
    testID,
  }: {
    children: React.ReactNode;
    selected?: boolean;
    onSelect?: () => void;
    testID?: string;
  }) => (
    <button data-testid={testID} aria-selected={selected} onClick={onSelect}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/dropdown-trigger", () => ({
  DropdownTrigger: ({
    children,
    disabled,
    testID,
  }: {
    children: React.ReactNode;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button data-testid={testID} disabled={disabled}>
      {children}
    </button>
  ),
}));

const providers = [
  {
    provider: "codex",
    label: "Codex",
    enabled: true,
    status: "ready",
    defaultModeId: "auto",
    modes: [
      { id: "read-only", label: "Read only", colorTier: "safe" },
      { id: "auto", label: "Auto", colorTier: "moderate" },
      { id: "full-access", label: "Full access", colorTier: "dangerous" },
    ],
  },
] as unknown as ProviderSnapshotEntry[];

const assistant: BotPermissions = {
  groups: ["observe", "create_agents", "manage_agents", "stop", "schedules"],
  modes: { codex: ["read-only"] },
};

afterEach(cleanup);

function renderFields(
  value: BotPermissions = assistant,
  options: { disabled?: boolean; legacyGroups?: boolean; collapsed?: boolean } = {},
) {
  const onChange = vi.fn();
  render(
    <BotPermissionFields
      providers={providers}
      value={value}
      onChange={onChange}
      disabled={options.disabled ?? false}
      legacyGroups={options.legacyGroups}
      collapsed={options.collapsed}
    />,
  );
  return onChange;
}

const level = () => screen.getByTestId("bot-level").getAttribute("data-value");

it("reads the default profile as the Assistant level", () => {
  renderFields();
  expect(level()).toBe("assistant");
  expect(screen.getByTestId("bot-level-summary").textContent).toBe("bots.levelSummary.assistant");
});

it("reads observe-only and manager profiles, and anything else as custom", () => {
  renderFields({ ...assistant, groups: ["observe"] });
  expect(level()).toBe("observe");
  cleanup();
  renderFields({
    ...assistant,
    groups: [...assistant.groups, "create_workspaces", "scripts"],
  });
  expect(level()).toBe("manager");
  cleanup();
  renderFields({ ...assistant, groups: [...assistant.groups, "terminals"] });
  expect(level()).toBe("custom");
});

it("counts the retired agents group as both agent groups", () => {
  renderFields({ ...assistant, groups: ["observe", "agents", "stop", "schedules"] });
  expect(level()).toBe("assistant");
  expect(screen.getByTestId("bot-group-manage_agents").getAttribute("aria-checked")).toBe("true");
});

it("applies a level's groups and keeps the modes", () => {
  const onChange = renderFields();
  fireEvent.click(screen.getByTestId("bot-level-manager"));
  expect(onChange).toHaveBeenLastCalledWith({
    groups: [...assistant.groups, "create_workspaces", "scripts"],
    modes: assistant.modes,
  });
  fireEvent.click(screen.getByTestId("bot-level-observe"));
  expect(onChange).toHaveBeenLastCalledWith({ groups: ["observe"], modes: assistant.modes });
});

it("keeps the launch list empty when enabling agent creation", () => {
  const onChange = renderFields({ groups: ["observe"], modes: {} });
  fireEvent.click(screen.getByTestId("bot-level-assistant"));
  expect(onChange).toHaveBeenLastCalledWith({
    groups: assistant.groups,
    modes: {},
  });
});

it("picking custom changes nothing but shows custom", () => {
  const onChange = renderFields();
  fireEvent.click(screen.getByTestId("bot-level-custom"));
  expect(onChange).not.toHaveBeenCalled();
  expect(level()).toBe("custom");
});

it("shows observe as always on, with no switch", () => {
  renderFields();
  const observe = screen.getByTestId("bot-group-observe");
  expect(observe.textContent).toContain("bots.alwaysAllowed");
  expect(observe.querySelector("[role=switch]")).toBeNull();
});

it("toggles groups", () => {
  const onChange = renderFields();
  fireEvent.click(screen.getByTestId("bot-group-scripts"));
  expect(onChange).toHaveBeenLastCalledWith({
    ...assistant,
    groups: [...assistant.groups, "scripts"],
  });
  fireEvent.click(screen.getByTestId("bot-group-create_agents"));
  expect(onChange).toHaveBeenLastCalledWith({
    ...assistant,
    groups: ["observe", "manage_agents", "stop", "schedules"],
  });
});

it("replaces the retired agents group when a switch changes", () => {
  const onChange = renderFields({ ...assistant, groups: ["observe", "agents", "stop"] });
  fireEvent.click(screen.getByTestId("bot-group-create_agents"));
  expect(onChange).toHaveBeenLastCalledWith({
    ...assistant,
    groups: ["observe", "manage_agents", "stop"],
  });
});

it("badges risky groups and warns only once they are on", () => {
  renderFields();
  expect(screen.getByTestId("bot-group-scripts-risk")).toBeTruthy();
  expect(screen.getByTestId("bot-group-terminals-risk")).toBeTruthy();
  expect(screen.queryByTestId("bot-group-terminals-warning")).toBeNull();
  expect(screen.getByTestId("bot-group-manage_agents-warning").textContent).toBe(
    "bots.commandReachHint",
  );
  cleanup();
  renderFields({ ...assistant, groups: [...assistant.groups, "terminals"] });
  expect(screen.getByTestId("bot-group-terminals-warning").textContent).toBe(
    "bots.commandRiskHint",
  );
});

it("offers workspace creation off by default", () => {
  renderFields();
  const create = screen.getByTestId("bot-group-create_workspaces");
  expect(create.getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByTestId("bot-group-workspaces")).toBeNull();
});

it("shows the single agents switch and no workspace creation on older hosts", () => {
  const onChange = renderFields(
    { ...assistant, groups: ["observe", "agents", "stop", "schedules"] },
    { legacyGroups: true },
  );
  expect(level()).toBe("assistant");
  expect(screen.getByTestId("bot-group-agents").getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByTestId("bot-group-create_agents")).toBeNull();
  expect(screen.queryByTestId("bot-group-create_workspaces")).toBeNull();
  fireEvent.click(screen.getByTestId("bot-level-manager"));
  expect(onChange).toHaveBeenLastCalledWith({
    ...assistant,
    groups: ["observe", "agents", "stop", "schedules", "scripts"],
  });
});

it("collapsed setup shows switches only for the custom level", () => {
  renderFields(assistant, { collapsed: true });
  expect(screen.queryByTestId("bot-group-create_agents")).toBeNull();
  expect(screen.getByTestId("bot-mode-codex")).toBeTruthy();
  fireEvent.click(screen.getByTestId("bot-level-custom"));
  expect(screen.getByTestId("bot-group-create_agents")).toBeTruthy();
});

it("shows the configured mode and stores the chosen one as the provider's only mode", () => {
  const onChange = renderFields({ ...assistant, modes: { codex: ["auto", "read-only"] } });
  expect(screen.getByTestId("bot-mode-codex").textContent).toBe("Auto");
  expect(screen.getByTestId("bot-mode-codex-option-auto").getAttribute("aria-selected")).toBe(
    "true",
  );
  fireEvent.click(screen.getByTestId("bot-mode-codex-option-full-access"));
  expect(onChange).toHaveBeenCalledWith({ ...assistant, modes: { codex: ["full-access"] } });
});

it("warns about a mode that runs commands without asking", () => {
  renderFields();
  expect(screen.queryByTestId("bot-mode-codex-warning")).toBeNull();
  cleanup();
  renderFields({ ...assistant, modes: { codex: ["full-access"] } });
  expect(screen.getByTestId("bot-mode-codex-warning").textContent).toBe("bots.unattendedModeHint");
});

it("translates AIT mode labels while saving the original mode ID", () => {
  const onChange = vi.fn();
  const provider = {
    ...providers[0],
    provider: "ait-agent",
    label: "AIT Agent",
    modes: [
      { id: "review", label: "Review edits and commands" },
      { id: "read-only", label: "Read only" },
    ],
  };
  render(
    <BotPermissionFields
      providers={[provider]}
      disabled={false}
      value={{ ...assistant, modes: { "ait-agent": ["read-only"] } }}
      onChange={onChange}
    />,
  );
  const option = screen.getByTestId("bot-mode-ait-agent-option-review");
  expect(option.textContent).toBe("agentControls.ait.review");
  fireEvent.click(option);
  expect(onChange).toHaveBeenCalledWith({ ...assistant, modes: { "ait-agent": ["review"] } });
});

it("keeps a saved mode the provider no longer lists", () => {
  renderFields({ ...assistant, modes: { codex: ["retired-mode"] } });
  expect(screen.getByTestId("bot-mode-codex").textContent).toBe("retired-mode");
});

it("choosing not to use a provider removes it", () => {
  const onChange = renderFields();
  fireEvent.click(screen.getByTestId("bot-mode-codex-option-none"));
  expect(onChange).toHaveBeenCalledWith({ groups: assistant.groups, modes: {} });
});

it("keeps a configured provider missing from the snapshot so it can be cleared", () => {
  const onChange = renderFields({ ...assistant, modes: { ...assistant.modes, gone: ["plan"] } });
  expect(screen.getByTestId("bot-mode-row-gone").textContent).toContain(
    "bots.providerUnavailableHint",
  );
  expect(screen.getByTestId("bot-mode-gone").textContent).toBe("plan");
  fireEvent.click(screen.getByTestId("bot-mode-gone-option-none"));
  expect(onChange).toHaveBeenCalledWith({ groups: assistant.groups, modes: assistant.modes });
});

it("disables every control when read-only", () => {
  const onChange = renderFields(assistant, { disabled: true });
  expect(screen.getByTestId("bot-group-create_agents")).toHaveProperty("disabled", true);
  expect(screen.getByTestId("bot-group-create_workspaces")).toHaveProperty("disabled", true);
  expect(screen.getByTestId("bot-mode-codex")).toHaveProperty("disabled", true);
  expect(screen.getByTestId("bot-level-manager")).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByTestId("bot-level-manager"));
  expect(onChange).not.toHaveBeenCalled();
});

it("chooses which Agents the Bot manages on hosts with a management scope", () => {
  const own: BotPermissions = { ...assistant, manageScope: "bot" };
  const onChange = vi.fn();
  render(
    <BotPermissionFields
      providers={providers}
      value={own}
      onChange={onChange}
      disabled={false}
      manageScope
    />,
  );
  expect(level()).toBe("assistant");
  const trigger = screen.getByTestId("bot-group-manage_agents");
  expect(trigger.textContent).toBe("bots.manageScope.bot");
  expect(screen.queryByTestId("bot-group-manage_agents-warning")).toBeNull();
  fireEvent.click(screen.getByTestId("bot-group-manage_agents-option-all"));
  expect(onChange).toHaveBeenLastCalledWith({ ...own, manageScope: "all" });
  fireEvent.click(screen.getByTestId("bot-group-manage_agents-option-off"));
  expect(onChange).toHaveBeenLastCalledWith({
    ...own,
    groups: ["observe", "create_agents", "stop", "schedules"],
  });
  fireEvent.click(screen.getByTestId("bot-level-manager"));
  expect(onChange).toHaveBeenLastCalledWith({
    groups: [...assistant.groups, "create_workspaces", "scripts"],
    modes: assistant.modes,
    manageScope: "all",
  });
});

it("warns when the Bot manages every Agent and shows off when it manages none", () => {
  renderFields({ ...assistant, manageScope: "all" });
  cleanup();
  render(
    <BotPermissionFields
      providers={providers}
      value={{ ...assistant, manageScope: "all" }}
      onChange={vi.fn()}
      disabled={false}
      manageScope
    />,
  );
  expect(level()).toBe("custom");
  expect(screen.getByTestId("bot-group-manage_agents-warning").textContent).toBe(
    "bots.commandReachHint",
  );
  cleanup();
  render(
    <BotPermissionFields
      providers={providers}
      value={{ ...assistant, groups: ["observe", "create_agents"] }}
      onChange={vi.fn()}
      disabled={false}
      manageScope
    />,
  );
  expect(screen.getByTestId("bot-group-manage_agents").textContent).toBe("bots.manageScope.off");
});
