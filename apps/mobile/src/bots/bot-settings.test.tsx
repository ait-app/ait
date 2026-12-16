// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotView } from "@ait/protocol/bot/types";
import { BotSettings } from "./bot-settings";
import { botKeys } from "./queries";
import type { Switch } from "@/components/ui/switch";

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

const { botRequest, canManage, confirmDialog, supported, notifications, client, closeTab } =
  vi.hoisted(() => ({
    client: { connected: true, exact: false, listProviderFeatures: vi.fn() },
    closeTab: vi.fn(),
    supported: { current: true },
    notifications: { current: true },
    botRequest: vi.fn(),
    canManage: vi.fn(() => true),
    confirmDialog: vi.fn(async (_options: unknown) => true),
  }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () =>
    client.connected ? { botRequest, listProviderFeatures: client.listProviderFeatures } : null,
}));
vi.mock("./session-tab", () => ({ closeBotSessionTab: closeTab }));
vi.mock("@/hosts/background-task-access", () => ({ canManageBackgroundTasks: canManage }));
vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => {} },
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("./styles", () => ({ botStyles: {}, botPermissionStyles: {} }));
vi.mock("./loading", () => ({ BotLoadingSpinner: () => null }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({
      sessions: {
        host: {
          serverInfo: {
            features: {
              workspaceBotPermissions: supported.current,
              workspaceBotAgentConfigs: client.exact,
              workspaceBotNotifications: notifications.current,
            },
          },
        },
      },
    }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: [
      { provider: "claude", label: "Claude", enabled: true, status: "ready", models: [] },
      {
        provider: "codex",
        label: "Codex",
        enabled: true,
        status: "ready",
        models: [{ id: "gpt", label: "GPT", thinkingOptions: [{ id: "high", label: "High" }] }],
        modes: [
          { id: "read-only", label: "Read only" },
          { id: "auto", label: "Auto" },
        ],
      },
    ],
    error: null,
  }),
}));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    value,
    options,
    onChange,
    disabled,
    testID,
  }: {
    value: string;
    options: { id: string; label: string }[];
    onChange: (value: string) => void;
    disabled?: boolean;
    testID: string;
  }) => (
    <select
      data-testid={testID}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.label}
        </option>
      ))}
    </select>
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
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children: React.ReactNode;
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  FormTextInput: ({
    initialValue,
    resetKey,
    onChangeText,
    editable,
    testID,
  }: {
    initialValue: string;
    resetKey: number;
    onChangeText: (text: string) => void;
    editable: boolean;
    testID: string;
  }) => (
    <textarea
      key={resetKey}
      data-testid={testID}
      defaultValue={initialValue}
      disabled={!editable}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));

const bot: BotView = {
  workspaceId: "workspace",
  execution: { provider: "codex", model: null, modeId: null, thinking: null },
  builtinChannelId: "22222222-2222-4222-8222-222222222222",
  state: { kind: "active" },
  createdAt: "2026-10-12",
};
let queryClient: QueryClient;
const onRemoved = vi.fn();

function settings(view: BotView) {
  return (
    <QueryClientProvider client={queryClient}>
      <BotSettings
        serverId="host"
        workspaceId="workspace"
        cwd="/repo"
        bot={view}
        interactive
        onRemoved={onRemoved}
      />
    </QueryClientProvider>
  );
}

function renderSettings(view: BotView = bot) {
  return render(settings(view));
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  botRequest.mockReset();
  botRequest.mockImplementation(async (method: string) => {
    if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
    throw new Error(`unexpected ${method}`);
  });
  canManage.mockReturnValue(true);
  client.connected = true;
  client.exact = false;
  client.listProviderFeatures.mockResolvedValue({ features: [] });
  closeTab.mockClear();
  supported.current = true;
  notifications.current = true;
  confirmDialog.mockClear();
  onRemoved.mockClear();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});

const withPermissions: BotView = {
  ...bot,
  permissions: {
    groups: ["observe", "agents", "stop", "schedules"],
    modes: { codex: ["read-only", "auto"] },
  },
};

describe("BotSettings permissions", () => {
  it("replaces legacy grants in one save and removes the final entry on a current host", async () => {
    client.exact = true;
    const updated = {
      ...withPermissions,
      permissions: {
        ...withPermissions.permissions!,
        modes: {},
        agentConfigs: [
          {
            provider: "codex",
            model: "gpt",
            modeId: "auto",
            thinkingOptionId: "high",
            featureValues: {},
          },
        ],
      },
    };
    botRequest.mockImplementation(async (method: string, params) => {
      if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
      if (method === "bot.permissions.update.request")
        return {
          bot: { ...withPermissions, permissions: params.permissions },
          appliesToNextTurn: true,
        };
      throw new Error(method);
    });
    const { rerender } = renderSettings(withPermissions);
    expect(screen.getByText("bots.agentLegacy")).toBeTruthy();
    fireEvent.click(screen.getByTestId("bot-agent-add"));
    for (const [field, value] of [
      ["provider", "codex"],
      ["model", "gpt"],
      ["thinking", "high"],
      ["mode", "auto"],
    ]) {
      fireEvent.change(screen.getByTestId("bot-agent-" + field), { target: { value } });
    }
    await waitFor(() =>
      expect(screen.getByTestId("bot-agent-save")).toHaveProperty("disabled", false),
    );
    expect(
      botRequest.mock.calls.filter(([method]) => method === "bot.permissions.update.request"),
    ).toHaveLength(0);
    fireEvent.click(screen.getByTestId("bot-agent-save"));
    await waitFor(() =>
      expect(queryClient.getQueryData(botKeys.bot("host", "workspace"))).toEqual(updated),
    );
    rerender(settings(updated));
    expect(screen.queryByTestId("bot-agent-clear-legacy")).toBeNull();
    fireEvent.click(screen.getByTestId("bot-agent-remove-0"));
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith("bot.permissions.update.request", {
        workspaceId: "workspace",
        permissions: { ...updated.permissions, agentConfigs: [] },
      }),
    );
  });

  it("shows missing models to read-only owners without permitting edits", () => {
    client.exact = true;
    canManage.mockReturnValue(false);
    renderSettings({
      ...withPermissions,
      permissions: {
        groups: ["observe"],
        modes: {},
        agentConfigs: [
          {
            provider: "gone",
            model: "unavailable",
            modeId: "auto",
            thinkingOptionId: null,
            featureValues: {},
          },
        ],
      },
    });
    expect(screen.getByTestId("bot-agent-row-0").textContent).toContain("gone / unavailable");
    for (const id of ["edit-0", "remove-0", "add"]) {
      expect(screen.getByTestId("bot-agent-" + id)).toHaveProperty("disabled", true);
    }
  });

  it("saves each permission change at once with the workspace id", async () => {
    const saved: BotView = {
      ...withPermissions,
      permissions: {
        groups: ["observe", "agents", "stop"],
        modes: withPermissions.permissions!.modes,
      },
    };
    let resolve: (value: { bot: BotView; appliesToNextTurn: boolean }) => void = () => {};
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
      if (method === "bot.permissions.update.request")
        return new Promise((done) => {
          resolve = done;
        });
      throw new Error(`unexpected ${method}`);
    });
    const { rerender } = renderSettings(withPermissions);
    expect(screen.queryByTestId("bot-permissions-save")).toBeNull();
    fireEvent.click(screen.getByTestId("bot-group-schedules"));
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith("bot.permissions.update.request", {
        workspaceId: "workspace",
        permissions: saved.permissions,
      }),
    );
    // The change shows while it saves.
    expect(screen.getByTestId("bot-group-schedules").getAttribute("aria-checked")).toBe("false");
    resolve({ bot: saved, appliesToNextTurn: true });
    await waitFor(() =>
      expect(queryClient.getQueryData(botKeys.bot("host", "workspace"))).toEqual(saved),
    );
    expect(await screen.findByTestId("bot-permissions-saved")).toBeTruthy();
    rerender(settings(saved));
    expect(screen.getByTestId("bot-permissions-saved")).toBeTruthy();
    expect(screen.getByTestId("bot-group-schedules").getAttribute("aria-checked")).toBe("false");
  });

  it("falls back to the host's permissions when a save fails", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
      if (method === "bot.permissions.update.request") throw new Error("refused");
      throw new Error(`unexpected ${method}`);
    });
    renderSettings(withPermissions);
    fireEvent.click(screen.getByTestId("bot-group-schedules"));
    expect(await screen.findByText("refused")).toBeTruthy();
    expect(screen.getByTestId("bot-group-schedules").getAttribute("aria-checked")).toBe("true");
  });

  it("applies a level in one save", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
      if (method === "bot.permissions.update.request")
        return { bot: withPermissions, appliesToNextTurn: true };
      throw new Error(`unexpected ${method}`);
    });
    renderSettings(withPermissions);
    fireEvent.click(screen.getByTestId("bot-level-observe"));
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith("bot.permissions.update.request", {
        workspaceId: "workspace",
        permissions: { groups: ["observe"], modes: withPermissions.permissions!.modes },
      }),
    );
  });

  it("shows a permission change made elsewhere", () => {
    const { rerender } = renderSettings(withPermissions);
    const remote: BotView = {
      ...withPermissions,
      permissions: {
        groups: ["observe", "agents", "stop", "terminals"],
        modes: { codex: ["auto"] },
      },
    };
    queryClient.setQueryData(botKeys.bot("host", "workspace"), remote);
    rerender(settings(remote));
    expect(screen.getByTestId("bot-group-schedules").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("bot-group-terminals").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("bot-mode-codex").textContent).toBe("Auto");
  });

  it("stays editable while the Bot is paused", () => {
    renderSettings({ ...withPermissions, state: { kind: "paused", reason: "user" } });
    expect(screen.getByTestId("bot-group-agents")).toHaveProperty("disabled", false);
  });

  it("guest_sees_permissions_read_only", () => {
    canManage.mockReturnValue(false);
    renderSettings(withPermissions);
    expect(screen.getByTestId("bot-group-agents")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("bot-mode-codex")).toHaveProperty("disabled", true);
  });

  it("hides permissions on hosts without the permissions method", () => {
    supported.current = false;
    renderSettings(withPermissions);
    expect(screen.queryByTestId("bot-permissions-section")).toBeNull();
    expect(screen.getByTestId("bot-provider")).toBeTruthy();
    expect(screen.getByTestId("bot-mode")).toBeTruthy();
    expect(screen.queryByText("bots.readOnlyHint")).toBeNull();
  });

  it("hides the mode picker on hosts with the permissions method", () => {
    renderSettings(withPermissions);
    expect(screen.queryByTestId("bot-mode")).toBeNull();
    expect(screen.getByText("bots.readOnlyHint")).toBeTruthy();
  });
});

describe("BotSettings", () => {
  it("updates execution with workspaceId", async () => {
    const updated = { ...bot, execution: { ...bot.execution, provider: "claude" } };
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
      if (method === "bot.update.request")
        return { bot: updated, configurationAppliesToNewSessions: true };
      throw new Error(`unexpected ${method}`);
    });
    renderSettings();
    expect(screen.queryByText("bots.configurationHint")).toBeNull();
    fireEvent.change(screen.getByTestId("bot-provider"), { target: { value: "claude" } });
    expect(screen.getByText("bots.configurationHint")).toBeTruthy();
    fireEvent.click(screen.getByTestId("bot-settings-save"));
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith("bot.update.request", {
        workspaceId: "workspace",
        execution: { provider: "claude", model: null, modeId: null, thinking: null },
      }),
    );
    await waitFor(() =>
      expect(queryClient.getQueryData(botKeys.bot("host", "workspace"))).toEqual(updated),
    );
  });

  it("pauses an active bot and resumes a paused bot", async () => {
    const paused: BotView = { ...bot, state: { kind: "paused", reason: "user" } };
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
      if (method === "bot.pause.request") return { bot: paused };
      if (method === "bot.resume.request") return { bot };
      throw new Error(`unexpected ${method}`);
    });
    renderSettings();
    expect(screen.getByTestId("bot-toggle-state").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByTestId("bot-toggle-state"));
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith("bot.pause.request", { workspaceId: "workspace" }),
    );
    await waitFor(() =>
      expect(queryClient.getQueryData(botKeys.bot("host", "workspace"))).toEqual(paused),
    );
    cleanup();
    renderSettings(paused);
    expect(screen.getByTestId("bot-toggle-state").getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByTestId("bot-toggle-state"));
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith("bot.resume.request", { workspaceId: "workspace" }),
    );
  });

  it("keeps the switch off when a missing directory prevents resuming", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.resume.request") throw new Error("WorkspaceNotFound");
      return { text: "memo", revision: "r1" };
    });
    renderSettings({ ...bot, state: { kind: "paused", reason: "directory_missing" } });
    expect(screen.getByText("bots.directoryMissing")).toBeTruthy();
    fireEvent.click(screen.getByTestId("bot-toggle-state"));
    expect(await screen.findByText("WorkspaceNotFound")).toBeTruthy();
    expect(screen.getByTestId("bot-toggle-state").getAttribute("aria-checked")).toBe("false");
  });

  it("clears the cached Bot and reports its removal", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
      if (method === "bot.remove.request") return { bot: { ...bot, state: { kind: "retired" } } };
      throw new Error(`unexpected ${method}`);
    });
    queryClient.setQueryData(botKeys.bot("host", "workspace"), bot);
    renderSettings();
    fireEvent.click(screen.getByText("bots.remove"));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(confirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({ message: "bots.removeConfirm", destructive: true }),
    );
    expect(botRequest).toHaveBeenCalledWith("bot.remove.request", { workspaceId: "workspace" });
    expect(queryClient.getQueryData(botKeys.bot("host", "workspace"))).toBeNull();
  });

  it("does not remove when the confirmation is declined", async () => {
    confirmDialog.mockResolvedValueOnce(false);
    renderSettings();
    fireEvent.click(screen.getByText("bots.remove"));
    await waitFor(() => expect(confirmDialog).toHaveBeenCalled());
    expect(botRequest).not.toHaveBeenCalledWith("bot.remove.request", expect.anything());
    expect(onRemoved).not.toHaveBeenCalled();
  });

  it("saves memory against workspaceId", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
      if (method === "bot.memory.update.request") return { revision: "r2" };
      throw new Error(`unexpected ${method}`);
    });
    renderSettings();
    fireEvent.change(await screen.findByTestId("bot-memory"), { target: { value: "new" } });
    fireEvent.click(screen.getByTestId("bot-memory-save"));
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith("bot.memory.update.request", {
        workspaceId: "workspace",
        text: "new",
        expected: "r1",
      }),
    );
  });

  it("hides pause, remove and save actions and disables edits for read-only users", async () => {
    canManage.mockReturnValue(false);
    renderSettings({ ...bot, state: { kind: "paused", reason: "user" } });
    expect(screen.getByTestId("bot-toggle-state")).toHaveProperty("disabled", true);
    expect(screen.queryByText("bots.remove")).toBeNull();
    expect((screen.getByTestId("bot-provider") as HTMLSelectElement).disabled).toBe(true);
    expect(screen.queryByTestId("bot-settings-save")).toBeNull();
    expect((await screen.findByTestId("bot-memory")) as HTMLTextAreaElement).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.queryByTestId("bot-memory-save")).toBeNull();
    expect(screen.queryByText("bots.resumeToEdit")).toBeNull();
  });

  it("disables memory saves until a paused Bot is resumed", async () => {
    renderSettings({ ...bot, state: { kind: "paused", reason: "user" } });
    fireEvent.change(await screen.findByTestId("bot-memory"), { target: { value: "new" } });
    expect(screen.getByTestId("bot-memory-save")).toHaveProperty("disabled", true);
    expect(screen.getAllByText("bots.resumeToEdit").length).toBeGreaterThan(0);
    expect(screen.getByTestId("bot-settings-save")).toHaveProperty("disabled", false);
  });

  it("explains a save refused because the Bot was paused elsewhere", async () => {
    const paused: BotView = { ...bot, state: { kind: "paused", reason: "user" } };
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
      if (method === "bot.memory.update.request")
        throw Object.assign(new Error("Bot conflict"), { code: "bot_conflict" });
      if (method === "bot.get.request") return { bot: paused };
      throw new Error(`unexpected ${method}`);
    });
    renderSettings();
    fireEvent.change(await screen.findByTestId("bot-memory"), { target: { value: "new" } });
    fireEvent.click(screen.getByTestId("bot-memory-save"));
    expect(await screen.findByText("bots.resumeToEdit")).toBeTruthy();
    expect(screen.queryByText("bots.memoryConflict")).toBeNull();
    expect(queryClient.getQueryData(botKeys.bot("host", "workspace"))).toEqual(paused);
  });

  it("reports a memory revision conflict while the Bot is active", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
      if (method === "bot.memory.update.request")
        throw Object.assign(new Error("Bot conflict"), { code: "bot_conflict" });
      if (method === "bot.get.request") return { bot };
      throw new Error(`unexpected ${method}`);
    });
    renderSettings();
    fireEvent.change(await screen.findByTestId("bot-memory"), { target: { value: "new" } });
    fireEvent.click(screen.getByTestId("bot-memory-save"));
    expect(await screen.findByText("bots.memoryConflict")).toBeTruthy();
    expect(screen.queryByText("bots.resumeToEdit")).toBeNull();
  });
});

describe("BotSettings notifications", () => {
  const withWakeScope: BotView = { ...bot, wakeScope: "own" };
  const entry = (sequence: number, wake: unknown, title: string) => ({
    sequence,
    admittedAt: "2026-11-12T00:00:00Z",
    notification: {
      id: `agent:a${sequence}:t`,
      workspaceId: "workspace",
      scope: "workspace",
      kind: "agent_failed",
      agentId: `a${sequence}`,
      scheduleId: null,
      runId: null,
      terminalId: null,
      title,
      summary: null,
      at: "2026-11-12T00:00:00Z",
      conversationId: null,
    },
    wake,
  });

  it.each([
    ["the host lacks the capability", false, withWakeScope],
    ["the Bot view has no wake scope", true, bot],
  ])("hides the section when %s", async (_case, capability, view) => {
    notifications.current = capability;
    renderSettings(view);
    await screen.findByTestId("bot-memory");
    expect(screen.queryByTestId("bot-notifications-section")).toBeNull();
    expect(screen.queryByTestId("bot-wake-scope")).toBeNull();
    expect(botRequest).not.toHaveBeenCalledWith(
      "bot.notifications.list.request",
      expect.anything(),
    );
  });

  it("saves only the wake scope and lists skipped notifications", async () => {
    const saved: BotView = { ...withWakeScope, wakeScope: "all" };
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
      if (method === "bot.notifications.list.request")
        return {
          headSequence: 2,
          seenSequence: null,
          wakeScope: "own",
          notifications: [
            entry(7, { state: "skipped", reason: "reported" }, 'Agent "g" finished'),
            entry(6, { state: "a_newer_state" }, 'Agent "f" failed'),
            entry(5, { state: "skipped", reason: "a_newer_reason" }, 'Agent "e" failed'),
            entry(4, { state: "skipped", reason: "blocked" }, 'Agent "d" failed'),
            entry(3, { state: "skipped", reason: "observed" }, 'Agent "c" failed'),
            entry(2, { state: "skipped", reason: "over_budget" }, 'Agent "b" failed'),
            entry(1, { state: "woke", conversationId: "c", turnId: "t" }, 'Agent "a" failed'),
          ],
        };
      if (method === "bot.update.request")
        return { bot: saved, configurationAppliesToNewSessions: true };
      throw new Error(`unexpected ${method}`);
    });
    const { rerender } = renderSettings(withWakeScope);
    expect(await screen.findByText('Agent "b" failed')).toBeTruthy();
    expect(screen.getByText(/bots\.notifications\.skipped\.over_budget/)).toBeTruthy();
    expect(screen.getByText(/bots\.notifications\.skipped\.observed/)).toBeTruthy();
    expect(screen.getByText(/bots\.notifications\.skipped\.blocked/)).toBeTruthy();
    expect(screen.getByText(/bots\.notifications\.skipped\.reported/)).toBeTruthy();
    expect(screen.getByText(/bots\.notifications\.skipped\.other/)).toBeTruthy();
    expect(screen.getByText(/bots\.notifications\.state\.other/)).toBeTruthy();
    expect(screen.getByText(/bots\.notifications\.state\.woke/)).toBeTruthy();
    expect(screen.queryByText(/a_newer/)).toBeNull();
    expect(botRequest).toHaveBeenCalledWith("bot.notifications.list.request", {
      workspaceId: "workspace",
      limit: 10,
    });
    expect(screen.getByText("bots.notifications.wakeScopeHint")).toBeTruthy();
    const select = screen.getByTestId("bot-wake-scope") as HTMLSelectElement;
    expect(select.value).toBe("own");
    fireEvent.change(select, { target: { value: "all" } });
    await waitFor(() =>
      // Without `execution`, a model changed on another device is not reverted.
      expect(botRequest).toHaveBeenCalledWith("bot.update.request", {
        workspaceId: "workspace",
        wakeScope: "all",
      }),
    );
    await waitFor(() =>
      expect(queryClient.getQueryData(botKeys.bot("host", "workspace"))).toEqual(saved),
    );
    rerender(settings(saved));
    expect((screen.getByTestId("bot-wake-scope") as HTMLSelectElement).value).toBe("all");
  });

  it("shows the wake scope read-only to guests", async () => {
    canManage.mockReturnValue(false);
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
      if (method === "bot.notifications.list.request")
        return { headSequence: 0, seenSequence: null, wakeScope: "all", notifications: [] };
      throw new Error(`unexpected ${method}`);
    });
    renderSettings({ ...withWakeScope, wakeScope: "all" });
    expect(await screen.findByText("bots.notifications.empty")).toBeTruthy();
    expect(screen.getByTestId("bot-wake-scope")).toHaveProperty("disabled", true);
  });
});

describe("BotSettings memory and removal edge cases", () => {
  it("refuses memory larger than the host limit without sending it", async () => {
    renderSettings();
    fireEvent.change(await screen.findByTestId("bot-memory"), {
      target: { value: "x".repeat(32 * 1024 + 1) },
    });
    fireEvent.click(screen.getByTestId("bot-memory-save"));
    expect(await screen.findByText("bots.memoryTooLong")).toBeTruthy();
    expect(botRequest).not.toHaveBeenCalledWith("bot.memory.update.request", expect.anything());
  });

  it("shows a memory save failure that is not a conflict as is", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
      if (method === "bot.memory.update.request") throw new Error("host unreachable");
      throw new Error(`unexpected ${method}`);
    });
    renderSettings();
    fireEvent.change(await screen.findByTestId("bot-memory"), { target: { value: "new" } });
    fireEvent.click(screen.getByTestId("bot-memory-save"));
    expect(await screen.findByText("host unreachable")).toBeTruthy();
    expect(botRequest).not.toHaveBeenCalledWith("bot.get.request", expect.anything());
  });

  it("reloads memory from the host and replaces the draft", async () => {
    let revision = 1;
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.memory.get.request") {
        return { text: revision === 1 ? "memo" : "fresh", revision: `r${revision}` };
      }
      throw new Error(`unexpected ${method}`);
    });
    renderSettings();
    fireEvent.change(await screen.findByTestId("bot-memory"), { target: { value: "local edit" } });
    revision = 2;
    const memoryActions = screen.getByTestId("bot-memory-save").parentElement;
    if (!memoryActions) throw new Error("memory actions not rendered");
    fireEvent.click(within(memoryActions).getByText("bots.reload"));
    await waitFor(() =>
      expect(screen.getByTestId<HTMLTextAreaElement>("bot-memory").value).toBe("fresh"),
    );
    expect(screen.getByTestId("bot-memory-save")).toHaveProperty("disabled", true);
  });

  it("closes the tabs of the sessions a removed Bot published", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.memory.get.request") return { text: "memo", revision: "r1" };
      if (method === "bot.conversation.list.request") {
        return {
          conversations: [{ sessionAgentId: "session-1" }, { sessionAgentId: null }],
        };
      }
      if (method === "bot.remove.request") return { bot: { ...bot, state: { kind: "retired" } } };
      throw new Error(`unexpected ${method}`);
    });
    renderSettings();
    fireEvent.click(screen.getByText("bots.remove"));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(closeTab).toHaveBeenCalledTimes(1);
    expect(closeTab).toHaveBeenCalledWith("host", "workspace", "session-1");
  });

  it("reports a disconnected host for every Bot action", async () => {
    client.connected = false;
    renderSettings(withPermissions);
    expect(screen.queryByTestId("bot-memory")).toBeNull();

    fireEvent.change(screen.getByTestId("bot-provider"), { target: { value: "claude" } });
    fireEvent.click(screen.getByTestId("bot-settings-save"));
    fireEvent.click(screen.getByTestId("bot-group-schedules"));
    fireEvent.click(screen.getByTestId("bot-toggle-state"));
    fireEvent.click(screen.getByText("bots.remove"));

    await waitFor(() =>
      expect(screen.getAllByText("bots.disconnected").length).toBeGreaterThanOrEqual(4),
    );
    expect(botRequest).not.toHaveBeenCalled();
    expect(onRemoved).not.toHaveBeenCalled();
  });
});
