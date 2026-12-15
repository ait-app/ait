// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BotView } from "@ait/protocol/bot/types";
import { WorkspaceBotTab, WorkspaceBotSettings } from "./workspace-bot-tab";

const { workspaceBot, canManage } = vi.hoisted(() => ({
  workspaceBot: vi.fn(),
  canManage: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./styles", () => ({ botStyles: {} }));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
  }: {
    children: React.ReactNode;
    onPress: () => void;
    testID?: string;
  }) => (
    <button data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("./loading", () => ({ BotLoadingSpinner: () => <div data-testid="bot-loading" /> }));
vi.mock("@/hosts/background-task-access", () => ({ canManageBackgroundTasks: canManage }));
vi.mock("./queries", () => ({ useWorkspaceBot: workspaceBot }));
vi.mock("./bot-setup", () => ({ BotSetup: () => <div data-testid="bot-setup" /> }));
vi.mock("./bot-settings", () => ({ BotSettings: () => <div data-testid="bot-settings-editor" /> }));
vi.mock("./bot-chat", () => ({ BotChat: () => <div data-testid="bot-history" /> }));

const activeBot: BotView = {
  workspaceId: "workspace",
  execution: { provider: "codex", model: null, modeId: null, thinking: null },
  builtinChannelId: "22222222-2222-4222-8222-222222222222",
  state: { kind: "active" },
  createdAt: "2026-11-06",
};

function mockWorkspaceBot(result: {
  data?: BotView | null;
  isPending?: boolean;
  error?: Error | null;
  refetch?: () => void;
}) {
  workspaceBot.mockReturnValue({
    data: result.data,
    isPending: result.isPending ?? false,
    error: result.error ?? null,
    refetch: result.refetch ?? vi.fn(),
  });
}

function mockCanManage(value: boolean) {
  canManage.mockReturnValue(value);
}

const props = { serverId: "server", workspaceId: "workspace", cwd: "/repo", interactive: true };
const openSettings = vi.fn();
function tabElement() {
  return <WorkspaceBotTab {...props} onSettings={openSettings} />;
}
function renderTab() {
  return render(tabElement());
}
function renderSettings() {
  return render(<WorkspaceBotSettings {...props} onConfigured={vi.fn()} onRemoved={vi.fn()} />);
}

beforeEach(() => {
  mockCanManage(true);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("shows a spinner while the workspace bot loads", () => {
  mockWorkspaceBot({ isPending: true });
  renderTab();
  expect(screen.getByTestId("bot-loading")).toBeTruthy();
  expect(screen.queryByTestId("bot-setup")).toBeNull();
});

it.each([null, { ...activeBot, state: { kind: "paused", reason: "user" } } as const])(
  "does not render chat for an inactive Bot %o",
  (data) => {
    mockWorkspaceBot({ data });
    renderTab();
    expect(screen.queryByTestId("workspace-bot-tab")).toBeNull();
    expect(screen.queryByTestId("bot-history")).toBeNull();
  },
);

it("keeps setup in workspace settings", () => {
  mockWorkspaceBot({ data: null });
  renderSettings();
  expect(screen.getByTestId("bot-setup")).toBeTruthy();
});

it("shows a read-only hint instead of the wizard for guests", () => {
  mockWorkspaceBot({ data: null });
  mockCanManage(false);
  renderSettings();
  expect(screen.queryByTestId("bot-setup")).toBeNull();
  expect(screen.getByText("bots.notConfigured")).toBeTruthy();
});

it("shows chat when setup finishes in workspace settings", () => {
  mockWorkspaceBot({ data: null });
  const { rerender } = renderTab();
  mockWorkspaceBot({ data: activeBot });
  rerender(tabElement());
  expect(screen.getByTestId("bot-history")).toBeTruthy();
  expect(screen.queryByTestId("bot-setup")).toBeNull();
});

it("opens settings from the chat without replacing history with the editor", () => {
  mockWorkspaceBot({ data: activeBot });
  const chat = renderTab();
  fireEvent.click(screen.getByTestId("bot-show-settings"));
  expect(openSettings).toHaveBeenCalledOnce();
  expect(screen.getByTestId("bot-history")).toBeTruthy();
  expect(screen.queryByTestId("bot-settings-editor")).toBeNull();
  chat.unmount();
  renderSettings();
  expect(screen.getByTestId("bot-settings-editor")).toBeTruthy();
  expect(screen.queryByTestId("bot-history")).toBeNull();
});

it("lets guests view settings of a configured bot", () => {
  mockWorkspaceBot({ data: activeBot });
  mockCanManage(false);
  renderSettings();
  expect(screen.getByTestId("bot-settings-editor")).toBeTruthy();
});

it("surfaces a failed Bot refresh above the chat with a reload action", () => {
  const refetch = vi.fn();
  mockWorkspaceBot({ data: activeBot, error: new Error("Host unreachable"), refetch });
  renderTab();
  expect(screen.getByTestId("bot-history")).toBeTruthy();
  expect(screen.getByText("Host unreachable")).toBeTruthy();
  fireEvent.click(screen.getByText("bots.reload"));
  expect(refetch).toHaveBeenCalledTimes(1);
});
