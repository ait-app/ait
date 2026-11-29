/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { useSessionStore } from "@/stores/session-store";

const SERVER = "host-a";

interface BotTabProps {
  serverId: string;
  workspaceId: string;
  cwd: string;
  view?: string;
  interactive: boolean;
  onChat: () => void;
  onSettings: () => void;
}

const h = vi.hoisted(() => ({
  pane: null as unknown,
  interactive: true,
  experimental: true,
  connected: true,
  cwd: "/repo" as string | null,
  botTab: null as unknown,
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/bots/loading", () => ({
  BotLoadingSpinner: () => <div data-testid="bot-loading" />,
}));
vi.mock("@/bots/styles", () => ({ botStyles: { empty: {}, hint: {} } }));
vi.mock("@/bots/workspace-bot-tab", () => ({
  WorkspaceBotTab: (props: unknown) => {
    h.botTab = props;
    return <div data-testid="bot-tab" />;
  },
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { experimentalFeatures: h.experimental } }),
}));
vi.mock("@/panels/pane-context", () => ({
  usePaneContext: () => h.pane,
  usePaneFocus: () => ({ isInteractive: h.interactive }),
}));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeIsConnected: () => h.connected }));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspaceFields: (
    _serverId: string,
    _workspaceId: string,
    select: (workspace: { workspaceDirectory: string | null }) => unknown,
  ) => select({ workspaceDirectory: h.cwd }),
}));

const { botPanelRegistration } = await import("./bot-panel");
const BotPanel = botPanelRegistration.component;

function setSupported(supported: boolean): void {
  useSessionStore.setState((previous) => ({
    sessions: {
      ...previous.sessions,
      [SERVER]: {
        ...previous.sessions[SERVER]!,
        serverInfo: { features: { workspaceBots: supported } },
      } as (typeof previous.sessions)[string],
    },
  }));
}

/** Renders the panel and waits for its lazily loaded bot tab module. */
async function open(): Promise<ReturnType<typeof render>> {
  const view = render(<BotPanel />);
  await act(async () => {
    await import("@/bots/workspace-bot-tab");
  });
  return view;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.pane = {
    serverId: SERVER,
    workspaceId: "workspace-a",
    target: { kind: "bot", view: "settings" },
    retargetCurrentTab: vi.fn(),
  };
  h.interactive = true;
  h.experimental = true;
  h.connected = true;
  h.cwd = "/repo";
  h.botTab = null;
  useSessionStore.getState().initializeSession(SERVER, {} as DaemonClient);
  setSupported(true);
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("BotPanel", () => {
  it.each([
    ["experimental features are off", () => (h.experimental = false), "bots.disabled"],
    ["the host is disconnected", () => (h.connected = false), "bots.disconnected"],
    ["the host has no bots", () => setSupported(false), "bots.unsupported"],
    ["the workspace has no directory", () => (h.cwd = null), "panels.file.directoryMissing"],
  ])("explains itself when %s", async (_name, arrange, message) => {
    arrange();
    const view = await open();

    expect(view.container.textContent).toBe(message);
    expect(screen.queryByTestId("bot-tab")).toBeNull();
  });

  it("reports the most basic blocker first when several apply", async () => {
    h.experimental = false;
    h.connected = false;
    h.cwd = null;
    const view = await open();

    expect(view.container.textContent).toBe("bots.disabled");
  });

  it("rejects a tab that is not the bot tab", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.pane = { serverId: SERVER, workspaceId: "workspace-a", target: { kind: "files" } };

    expect(() => render(<BotPanel />)).toThrow(/requires bot target/);
  });

  it("opens the workspace's bot on the requested view and switches views in place", async () => {
    await open();
    const pane = h.pane as { retargetCurrentTab: ReturnType<typeof vi.fn> };
    const botTab = h.botTab as BotTabProps;

    expect(screen.getByTestId("bot-tab")).toBeTruthy();
    expect(botTab).toMatchObject({
      serverId: SERVER,
      workspaceId: "workspace-a",
      cwd: "/repo",
      view: "settings",
      interactive: true,
    });

    botTab.onChat();
    expect(pane.retargetCurrentTab).toHaveBeenLastCalledWith({ kind: "bot" });

    botTab.onSettings();
    expect(pane.retargetCurrentTab).toHaveBeenLastCalledWith({ kind: "bot", view: "settings" });
  });
});
