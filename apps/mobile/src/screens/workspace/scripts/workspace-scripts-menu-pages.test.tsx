/**
 * @vitest-environment jsdom
 */
import { i18n } from "@/i18n/i18next";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React, { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { useWorkspaceScriptsMenuPages } from "./workspace-scripts-menu-pages";

type Script = WorkspaceDescriptor["scripts"][number];

const h = vi.hoisted(() => ({
  activeConnection: null as unknown,
  toast: { show: vi.fn(), error: vi.fn(), copied: vi.fn() },
  setStringAsync: vi.fn(async (_text: string) => true),
  openServiceUrl: vi.fn(async (_url: string, _options: unknown) => undefined),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenuItem: ({
    children,
    description,
    disabled,
    onSelect,
    testID,
    trailing,
    leading,
  }: {
    children: ReactNode;
    description?: string;
    disabled?: boolean;
    onSelect: () => void;
    testID: string;
    trailing?: ReactNode;
    leading?: ReactNode;
  }) => (
    <button
      type="button"
      data-testid={testID}
      data-description={description ?? ""}
      disabled={disabled}
      onClick={onSelect}
    >
      {leading}
      <span data-testid="row-label">{children}</span>
      {trailing}
    </button>
  ),
  DropdownMenuSubTrigger: ({
    children,
    id,
    value,
    testID,
    leading,
  }: {
    children: ReactNode;
    id: string;
    value?: string;
    testID: string;
    leading?: ReactNode;
  }) => (
    <div data-testid={testID} data-opens-page={id} data-value={value ?? ""}>
      {leading}
      <span data-testid="row-label">{children}</span>
    </div>
  ),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: () => ({ activeConnection: h.activeConnection }),
}));

vi.mock("@/contexts/toast-context", () => ({ useToast: () => h.toast }));

vi.mock("expo-clipboard", () => ({ setStringAsync: (text: string) => h.setStringAsync(text) }));

vi.mock("@/desktop/open-service-url", () => ({
  openServiceUrl: (url: string, options: unknown) => h.openServiceUrl(url, options),
}));

vi.mock("lucide-react-native", () => {
  const icon = (name: string) => (props: { uniProps?: (theme: unknown) => { color: string } }) => {
    const theme = {
      colors: {
        foregroundMuted: "muted",
        palette: { blue: { 500: "blue" }, green: { 500: "green" }, red: { 500: "red" } },
      },
    };
    return <span data-icon={name} data-color={props.uniProps?.(theme).color ?? ""} />;
  };
  return {
    Copy: icon("Copy"),
    Eye: icon("Eye"),
    Globe: icon("Globe"),
    Play: icon("Play"),
    RotateCw: icon("RotateCw"),
    Square: icon("Square"),
    SquareTerminal: icon("SquareTerminal"),
  };
});

vi.mock("react-native-unistyles", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("react-native-unistyles")),
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));

const SERVER_ID = "server-1";
const WORKSPACE_ID = "ws-1";

function script(input: Partial<Script> & Pick<Script, "scriptName">): Script {
  return {
    type: "script",
    hostname: input.scriptName,
    port: null,
    lifecycle: "stopped",
    health: null,
    exitCode: null,
    terminalId: null,
    ...input,
  } as Script;
}

function makeClient() {
  return {
    startWorkspaceScript: vi.fn(async (_workspaceId: string, scriptName: string) => ({
      error: null as string | null,
      script: { scriptName, terminalId: `terminal-${scriptName}` } as {
        scriptName: string;
        terminalId: string | null;
        runId?: string;
      } | null,
    })),
    stopWorkspaceScript: vi.fn(async () => ({ error: null })),
    killTerminal: vi.fn(async (terminalId: string) => ({ terminalId, success: true })),
  };
}

interface HarnessProps {
  scripts: Script[];
  liveTerminalIds: string[];
  onScriptTerminalStarted: (terminalId: string) => void;
  onViewTerminal: (terminalId: string) => void;
  onOpenUrlInBrowserTab: (url: string) => void;
}

let latestNeedsAttention = false;

function Harness(props: HarnessProps) {
  const { trigger, pages, needsAttention } = useWorkspaceScriptsMenuPages({
    serverId: SERVER_ID,
    workspaceId: WORKSPACE_ID,
    ...props,
  });
  latestNeedsAttention = needsAttention;
  return (
    <>
      <div data-testid="menu-root">{trigger}</div>
      {pages.map((page) => (
        <section key={page.id} data-testid={`page-${page.id}`} aria-label={String(page.title)}>
          {page.content}
        </section>
      ))}
    </>
  );
}

function renderMenu(
  scripts: Script[],
  options: { liveTerminalIds?: string[]; client?: ReturnType<typeof makeClient> | null } = {},
) {
  const client = options.client === undefined ? makeClient() : options.client;
  useSessionStore.getState().initializeSession(SERVER_ID, client as unknown as DaemonClient);
  const queryClient = new QueryClient();
  const handlers = {
    onScriptTerminalStarted: vi.fn(),
    onViewTerminal: vi.fn(),
    onOpenUrlInBrowserTab: vi.fn(),
  };
  const liveTerminalIds = options.liveTerminalIds ?? [];
  const build = (nextScripts: Script[]) => (
    <QueryClientProvider client={queryClient}>
      <Harness scripts={nextScripts} liveTerminalIds={liveTerminalIds} {...handlers} />
    </QueryClientProvider>
  );
  const view = render(build(scripts));
  return {
    client,
    handlers,
    rerender: (nextScripts: Script[]) => view.rerender(build(nextScripts)),
  };
}

function page(scriptName?: string) {
  return within(
    screen.getByTestId(
      scriptName ? `page-workspace-scripts/${scriptName}` : "page-workspace-scripts",
    ),
  );
}

function t(key: string, options?: Record<string, unknown>): string {
  return i18n.t(key, options ?? {});
}

const web = (overrides: Partial<Script> = {}) =>
  script({
    scriptName: "web",
    type: "service",
    lifecycle: "running",
    port: 5173,
    terminalId: "terminal-web",
    ...overrides,
  });

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.activeConnection = { type: "accountRelay", endpoint: "relay", display: "Relay" };
  h.toast.show.mockClear();
  h.toast.copied.mockClear();
  h.setStringAsync.mockClear();
  h.openServiceUrl.mockClear();
  latestNeedsAttention = false;
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER_ID);
  vi.unstubAllGlobals();
});

describe("useWorkspaceScriptsMenuPages", () => {
  it("offers nothing for a workspace without scripts", () => {
    renderMenu([]);

    expect(screen.getByTestId("menu-root").children).toHaveLength(0);
    expect(screen.queryByTestId("page-workspace-scripts")).toBeNull();
    expect(latestNeedsAttention).toBe(false);
  });

  it("adds a Scripts row that names the only running script", () => {
    renderMenu([script({ scriptName: "lint" }), web({ health: "healthy" })]);
    const trigger = screen.getByTestId("workspace-header-scripts");

    expect(trigger.getAttribute("data-opens-page")).toBe("workspace-scripts");
    expect(within(trigger).getByTestId("row-label").textContent).toBe(t("workspace.scripts.title"));
    expect(trigger.getAttribute("data-value")).toBe("web");
    expect(trigger.querySelector("[data-icon='Play']")?.getAttribute("data-color")).toBe("green");
    expect(screen.getByTestId("page-workspace-scripts").getAttribute("aria-label")).toBe(
      t("workspace.scripts.title"),
    );
    expect(latestNeedsAttention).toBe(false);
  });

  it("counts running scripts and flags the menu when a service is unhealthy", () => {
    renderMenu([
      web({ health: "unhealthy" }),
      script({ scriptName: "worker", lifecycle: "running" }),
    ]);
    const trigger = screen.getByTestId("workspace-header-scripts");

    expect(trigger.getAttribute("data-value")).toBe(
      t("workspace.scripts.states.runningCount", { count: 2 }),
    );
    expect(trigger.querySelector("[data-icon='Play']")?.getAttribute("data-color")).toBe("red");
    expect(latestNeedsAttention).toBe(true);
  });

  it("shows an idle Scripts row with no value when nothing runs", () => {
    renderMenu([script({ scriptName: "lint" })]);
    const trigger = screen.getByTestId("workspace-header-scripts");

    expect(trigger.getAttribute("data-value")).toBe("");
    expect(trigger.querySelector("[data-icon='Play']")?.getAttribute("data-color")).toBe("muted");
  });

  it("lists running scripts as links to their page and stopped ones as run buttons", async () => {
    const { client, handlers } = renderMenu([
      web(),
      script({ scriptName: "lint", exitCode: 2 }),
      script({ scriptName: "build", exitCode: 0 }),
      script({ scriptName: "docs" }),
    ]);
    const running = page().getByTestId("workspace-scripts-row-web");

    expect(running.getAttribute("data-opens-page")).toBe("workspace-scripts/web");
    expect(running.getAttribute("data-value")).toBe(t("workspace.scripts.states.running"));
    expect(running.querySelector("[data-icon='Globe']")?.getAttribute("data-color")).toBe("blue");
    const lint = page().getByTestId("workspace-scripts-row-lint");
    expect(lint.querySelector("[data-icon='SquareTerminal']")?.getAttribute("data-color")).toBe(
      "muted",
    );
    expect(
      within(lint).getByText(t("workspace.scripts.states.exitCode", { code: 2 })),
    ).toBeTruthy();
    expect(
      within(page().getByTestId("workspace-scripts-row-build")).getByText(
        t("workspace.scripts.states.exitCode", { code: 0 }),
      ),
    ).toBeTruthy();
    expect(page().getByTestId("workspace-scripts-row-docs").textContent).toBe("docs");

    fireEvent.click(lint);

    await waitFor(() => {
      expect(handlers.onScriptTerminalStarted).toHaveBeenCalledWith("terminal-lint");
    });
    expect(client?.startWorkspaceScript).toHaveBeenCalledWith(WORKSPACE_ID, "lint");
  });

  it("opens, views, copies, restarts and stops a running service from its page", async () => {
    const { client, handlers, rerender } = renderMenu([web()], {
      liveTerminalIds: ["terminal-web"],
    });
    expect(screen.getByTestId("page-workspace-scripts/web").getAttribute("aria-label")).toBe("web");

    fireEvent.click(page("web").getByTestId("workspace-script-web-open"));
    expect(h.openServiceUrl).toHaveBeenCalledWith("http://localhost:5173", {
      openInApp: handlers.onOpenUrlInBrowserTab,
    });

    fireEvent.click(page("web").getByTestId("workspace-script-web-view"));
    expect(handlers.onViewTerminal).toHaveBeenCalledWith("terminal-web");

    const copy = page("web").getByTestId("workspace-script-web-copy");
    expect(copy.getAttribute("data-description")).toBe("localhost:5173");
    fireEvent.click(copy);
    expect(h.setStringAsync).toHaveBeenCalledWith("http://localhost:5173");
    expect(h.toast.copied).toHaveBeenCalledWith("localhost:5173");

    fireEvent.click(page("web").getByTestId("workspace-script-web-restart"));
    await waitFor(() => {
      expect(client?.killTerminal).toHaveBeenCalledWith("terminal-web");
    });
    // The second half of a restart waits for the daemon to report the script stopped.
    expect(client?.startWorkspaceScript).not.toHaveBeenCalled();
    rerender([web({ lifecycle: "stopped", terminalId: null })]);
    await waitFor(() => {
      expect(client?.startWorkspaceScript).toHaveBeenCalledWith(WORKSPACE_ID, "web");
    });
    expect(h.toast.show).not.toHaveBeenCalled();
  });

  it("manages a script run without attaching to or killing a logical terminal id", async () => {
    const client = makeClient();
    const run = web({ runId: "run-web" });
    client.startWorkspaceScript.mockResolvedValue({
      error: null,
      script: { ...run, terminalId: "terminal-web", runId: "run-web" },
    });
    const { handlers, rerender } = renderMenu([web({ lifecycle: "stopped", terminalId: null })], {
      client,
    });
    fireEvent.click(page("web").getByTestId("workspace-script-web-run"));
    await waitFor(() => expect(client.startWorkspaceScript).toHaveBeenCalledOnce());
    rerender([run]);
    fireEvent.click(page("web").getByTestId("workspace-script-web-stop"));
    await waitFor(() =>
      expect(client.stopWorkspaceScript).toHaveBeenCalledWith(WORKSPACE_ID, "web"),
    );
    expect(handlers.onScriptTerminalStarted).not.toHaveBeenCalled();
    expect(client.killTerminal).not.toHaveBeenCalled();
  });

  it("stops a running script without starting it again", async () => {
    const { client, rerender } = renderMenu([web()]);

    fireEvent.click(page("web").getByTestId("workspace-script-web-stop"));
    await waitFor(() => {
      expect(client?.killTerminal).toHaveBeenCalledWith("terminal-web");
    });
    rerender([web({ lifecycle: "stopped", terminalId: null })]);

    expect(client?.startWorkspaceScript).not.toHaveBeenCalled();
    expect(page("web").getByTestId("workspace-script-web-run")).toBeTruthy();
  });

  it("addresses a service through the host it is reached on", () => {
    h.activeConnection = { type: "directTcp", endpoint: "192.168.1.20:6767" };
    renderMenu([web()]);

    expect(
      page("web").getByTestId("workspace-script-web-copy").getAttribute("data-description"),
    ).toBe("192.168.1.20:5173");
  });

  it("leaves out link and terminal rows that have nothing to open", () => {
    renderMenu([script({ scriptName: "worker", lifecycle: "running", terminalId: "terminal-w" })]);

    expect(page("worker").queryByTestId("workspace-script-worker-open")).toBeNull();
    expect(page("worker").queryByTestId("workspace-script-worker-copy")).toBeNull();
    // Its terminal is not in the live list, so there is nothing to view yet.
    expect(page("worker").queryByTestId("workspace-script-worker-view")).toBeNull();
    expect(page("worker").getByTestId("workspace-script-worker-restart")).toBeTruthy();
    expect(page("worker").getByTestId("workspace-script-worker-stop")).toBeTruthy();
  });

  it("runs a stopped script from its own page and shows its last exit code", async () => {
    const { client } = renderMenu([script({ scriptName: "lint", exitCode: 1 })]);
    const run = page("lint").getByTestId("workspace-script-lint-run");

    expect(within(run).getByTestId("row-label").textContent).toBe(
      t("workspace.scripts.actions.run"),
    );
    expect(within(run).getByText(t("workspace.scripts.states.exitCode", { code: 1 }))).toBeTruthy();
    fireEvent.click(run);

    await waitFor(() => {
      expect(client?.startWorkspaceScript).toHaveBeenCalledWith(WORKSPACE_ID, "lint");
    });
  });

  it("reports the daemon's reason when a script fails to start", async () => {
    const client = makeClient();
    client.startWorkspaceScript.mockResolvedValue({ error: "port 5173 in use", script: null });
    const { handlers } = renderMenu([script({ scriptName: "lint" })], { client });

    fireEvent.click(page("lint").getByTestId("workspace-script-lint-run"));

    await waitFor(() => {
      expect(h.toast.show).toHaveBeenCalledWith("port 5173 in use", { variant: "error" });
    });
    expect(handlers.onScriptTerminalStarted).not.toHaveBeenCalled();
  });

  it("does not report a terminal for a start that produced none", async () => {
    const client = makeClient();
    client.startWorkspaceScript.mockResolvedValue({
      error: null,
      script: { scriptName: "lint", terminalId: null },
    });
    const { handlers } = renderMenu([script({ scriptName: "lint" })], { client });

    fireEvent.click(page("lint").getByTestId("workspace-script-lint-run"));

    await waitFor(() => {
      expect(client.startWorkspaceScript).toHaveBeenCalledOnce();
    });
    expect(handlers.onScriptTerminalStarted).not.toHaveBeenCalled();
    expect(h.toast.show).not.toHaveBeenCalled();
  });

  it("explains a start or stop attempted without a host client", async () => {
    renderMenu([script({ scriptName: "lint" }), web()], { client: null });

    fireEvent.click(page("lint").getByTestId("workspace-script-lint-run"));
    await waitFor(() => {
      expect(h.toast.show).toHaveBeenCalledWith(t("common.errors.daemonClientUnavailable"), {
        variant: "error",
      });
    });

    h.toast.show.mockClear();
    fireEvent.click(page("web").getByTestId("workspace-script-web-stop"));
    await waitFor(() => {
      expect(h.toast.show).toHaveBeenCalledWith(t("common.errors.daemonClientUnavailable"), {
        variant: "error",
      });
    });
  });

  it("reports a stop that the host refuses and gives up the pending restart", async () => {
    const client = makeClient();
    client.killTerminal.mockResolvedValue({ terminalId: "terminal-web", success: false });
    const { rerender } = renderMenu([web()], { client });

    fireEvent.click(page("web").getByTestId("workspace-script-web-restart"));
    await waitFor(() => {
      expect(h.toast.show).toHaveBeenCalledWith(
        t("workspace.scripts.states.stopFailed", { scriptName: "web" }),
        { variant: "error" },
      );
    });
    rerender([web({ lifecycle: "stopped", terminalId: null })]);

    expect(client.startWorkspaceScript).not.toHaveBeenCalled();
  });

  it("cannot stop a running script that has no terminal to kill", async () => {
    const client = makeClient();
    renderMenu([script({ scriptName: "worker", lifecycle: "running" })], { client });

    fireEvent.click(page("worker").getByTestId("workspace-script-worker-stop"));

    await waitFor(() => {
      expect(h.toast.show).toHaveBeenCalledWith(
        t("workspace.scripts.states.stopFailed", { scriptName: "worker" }),
        { variant: "error" },
      );
    });
    expect(client.killTerminal).not.toHaveBeenCalled();
  });
});
