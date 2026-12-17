/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { Terminal } from "lucide-react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { queryClient } from "@/data/query-client";
import type { PanelDescriptor } from "@/panels/panel-registry";
import { useSessionStore } from "@/stores/session-store";

const SERVER = "host-a";

interface TerminalPaneProps {
  serverId: string;
  readOnly?: boolean;
  cwd: string;
  terminalId: string;
  isWorkspaceFocused: boolean;
  isPaneFocused: boolean;
  onOpenFileExplorer: () => void;
  onOpenWorkspaceFile: unknown;
}

const h = vi.hoisted(() => ({
  pane: null as unknown,
  directory: "/repo" as string | null,
  workspace: null as unknown,
  terminalPane: null as unknown,
  sharePermission: undefined as "viewer" | "collaborator" | undefined,
  openCompactFileExplorer: null as unknown as (input: unknown) => void,
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [
    {
      serverId: "shared:s",
      connections: [
        {
          type: "accountRelay",
          id: "g",
          center: "https://center.test",
          shareId: "s",
          shareResourceKind: "workspace",
          sharePermission: h.sharePermission,
        },
      ],
    },
  ],
}));
vi.mock("@/runtime/account-state", () => ({
  useAccountState: () => ({ status: "online", accountId: "alice", center: "https://center.test" }),
}));
vi.mock("@/components/terminal-pane", () => ({
  TerminalPane: (props: unknown) => {
    h.terminalPane = props;
    return <div data-testid="terminal-pane" />;
  },
}));
vi.mock("@/panels/pane-context", () => ({
  usePaneContext: () => h.pane,
  usePaneFocus: () => ({ isWorkspaceFocused: true, isPaneFocused: false }),
}));
vi.mock("@/stores/panel-store", () => ({
  usePanelStore: (
    selector: (state: { openCompactFileExplorer: (input: unknown) => void }) => unknown,
  ) => selector({ openCompactFileExplorer: (input: unknown) => h.openCompactFileExplorer(input) }),
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspaceDirectory: () => h.directory,
  useWorkspaceFields: (
    _serverId: string,
    _workspaceId: string,
    select: (workspace: unknown) => unknown,
  ) => (h.workspace ? select(h.workspace) : null),
}));

const { terminalPanelRegistration } = await import("./terminal-panel");
const TerminalPanel = terminalPanelRegistration.component;

let listTerminals: ReturnType<typeof vi.fn>;
let latest: PanelDescriptor | null;

function Probe({
  workspaceId = "workspace-a",
  serverId = SERVER,
}: {
  workspaceId?: string;
  serverId?: string;
}) {
  latest = terminalPanelRegistration.useDescriptor(
    { kind: "terminal", terminalId: "terminal-1" },
    { serverId, workspaceId, tabId: "tab-1" },
  );
  return null;
}

function terminalPane(): TerminalPaneProps {
  return h.terminalPane as TerminalPaneProps;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.pane = {
    serverId: SERVER,
    workspaceId: "workspace-a",
    target: { kind: "terminal", terminalId: "terminal-1" },
    openFileInWorkspace: vi.fn(),
  };
  h.directory = "/repo";
  h.workspace = { workspaceDirectory: "/repo", projectKind: "git" };
  h.terminalPane = null;
  h.sharePermission = undefined;
  h.openCompactFileExplorer = vi.fn();
  latest = null;
  listTerminals = vi.fn(async () => ({ terminals: [] }));
  useSessionStore
    .getState()
    .initializeSession(SERVER, { listTerminals } as unknown as DaemonClient);
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useSessionStore.getState().clearSession(SERVER);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("terminal tab descriptor", () => {
  it("shows a loading fallback title until the terminal list arrives", async () => {
    listTerminals.mockResolvedValue({
      terminals: [
        { id: "terminal-0", name: "other" },
        {
          id: "terminal-1",
          name: "zsh",
          title: "  npm run dev  ",
          activity: { state: "working", attentionReason: null, changedAt: 1 },
        },
      ],
    });
    render(<Probe />);

    expect(latest).toMatchObject({
      label: "workspace.tabs.fallback.terminal",
      subtitle: "workspace.tabs.fallback.terminal",
      titleState: "loading",
      icon: Terminal,
      statusBucket: null,
    });

    await waitFor(() => expect(latest?.titleState).toBe("ready"));

    expect(listTerminals).toHaveBeenCalledWith("/repo", undefined, { workspaceId: "workspace-a" });
    expect(latest).toMatchObject({
      label: "npm run dev",
      tooltip: "npm run dev",
      subtitle: "workspace.tabs.fallback.terminal",
      statusBucket: "running",
    });
  });

  it("falls back to the terminal's name, then to the generic label", async () => {
    listTerminals.mockResolvedValue({
      terminals: [
        {
          id: "terminal-1",
          name: "zsh",
          activity: { state: "attention", attentionReason: "finished", changedAt: 1 },
        },
      ],
    });
    const view = render(<Probe />);
    await waitFor(() => expect(latest?.label).toBe("zsh"));
    expect(latest?.statusBucket).toBe("attention");

    view.unmount();
    queryClient.clear();
    listTerminals.mockResolvedValue({ terminals: [{ id: "terminal-1", name: "  " }] });
    render(<Probe />);
    await waitFor(() => expect(latest?.titleState).toBe("ready"));

    expect(latest?.label).toBe("workspace.tabs.fallback.terminal");
  });

  it("lists terminals for the directory alone when the tab has no workspace id", async () => {
    render(<Probe workspaceId="" />);
    await waitFor(() => expect(latest?.titleState).toBe("ready"));

    expect(listTerminals).toHaveBeenCalledWith("/repo", undefined, { workspaceId: undefined });
  });

  it("does not ask for terminals without a workspace directory", () => {
    h.directory = null;
    render(<Probe />);

    expect(listTerminals).not.toHaveBeenCalled();
    expect(latest).toMatchObject({ label: "workspace.tabs.fallback.terminal", statusBucket: null });
  });
});

describe("TerminalPanel", () => {
  it.each([
    ["s", "alice", "collaborator", false],
    ["s", "alice", "viewer", true],
    ["s", "alice", undefined, true],
    ["s", "bob", "collaborator", true],
    ["other", "alice", "collaborator", true],
  ] as const)(
    "checks the active share, creator and Host grant for %s / %s / %s",
    async (shareId, userId, permission, readOnly) => {
      h.sharePermission = permission;
      const serverId = "shared:s";
      h.pane = { ...(h.pane as object), serverId };
      listTerminals.mockResolvedValue({
        terminals: [{ id: "terminal-1", name: "shell", createdBy: { userId, shareId } }],
      });
      useSessionStore.getState().initializeSession(serverId, {
        listTerminals,
        getLastServerInfoMessage: () => ({
          shareCapabilities: { terminalInput: permission === "collaborator" },
        }),
      } as unknown as DaemonClient);
      render(
        <>
          <Probe serverId={serverId} />
          <TerminalPanel />
        </>,
      );
      expect(terminalPane().readOnly).toBe(true);
      await waitFor(() => expect(latest?.label).toBe("shell"));
      expect(latest?.subtitle).toBe(
        readOnly ? "taskBoard.readOnly" : "workspace.tabs.fallback.terminal",
      );
      await waitFor(() => expect(terminalPane().readOnly).toBe(readOnly));
      useSessionStore.getState().clearSession(serverId);
    },
  );
  it("says the workspace directory is missing instead of opening a terminal", () => {
    h.workspace = null;
    const view = render(<TerminalPanel />);

    expect(view.container.textContent).toBe("panels.file.directoryMissing");
    expect(screen.queryByTestId("terminal-pane")).toBeNull();
  });

  it("rejects a tab that is not a terminal tab", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.pane = { serverId: SERVER, workspaceId: "workspace-a", target: { kind: "files" } };

    expect(() => render(<TerminalPanel />)).toThrow(/requires terminal target/);
  });

  it("opens the terminal in the workspace directory with the pane's focus", () => {
    render(<TerminalPanel />);

    expect(terminalPane()).toMatchObject({
      serverId: SERVER,
      cwd: "/repo",
      terminalId: "terminal-1",
      isWorkspaceFocused: true,
      isPaneFocused: false,
    });
    expect(terminalPane().onOpenWorkspaceFile).toBe(
      (h.pane as { openFileInWorkspace: unknown }).openFileInWorkspace,
    );
  });

  it.each([
    ["git", true],
    ["directory", false],
  ])("opens the compact file explorer for a %s workspace", (projectKind, isGit) => {
    h.workspace = { workspaceDirectory: "/repo", projectKind };
    render(<TerminalPanel />);

    terminalPane().onOpenFileExplorer();

    expect(h.openCompactFileExplorer).toHaveBeenCalledWith({
      serverId: SERVER,
      cwd: "/repo",
      isGit,
    });
  });
});
