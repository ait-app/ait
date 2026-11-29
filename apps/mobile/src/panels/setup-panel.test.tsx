/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { CheckCircle2, CircleAlert, SquareTerminal } from "lucide-react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PanelDescriptor } from "@/panels/panel-registry";
import {
  useWorkspaceSetupStore,
  type WorkspaceSetupProgressPayload,
} from "@/stores/workspace-setup-store";

const SERVER = "host-a";
const WORKSPACE = "workspace-a";

type SetupPayload = Omit<WorkspaceSetupProgressPayload, "workspaceId">;
type SetupCommand = SetupPayload["detail"]["commands"][number];

interface ObservationHandlers {
  snapshot: (response: { workspaceId: string; snapshot: SetupPayload | null }) => void;
  update: (message: { type: string; payload: { workspaceId: string } }) => void;
}

const h = vi.hoisted(() => ({
  client: null as unknown,
  active: true,
  appVisible: true,
  features: { workspaceSetupObservation: true, workspaceSetupRun: true } as Record<string, boolean>,
  target: { kind: "setup", workspaceId: "workspace-a" } as { kind: string; workspaceId?: string },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("@/hooks/use-retained-panel-active", () => ({
  useRetainedPanelActive: () => h.active,
}));
vi.mock("@/hooks/use-app-visible", () => ({ useAppActivelyVisible: () => h.appVisible }));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="spinner" />,
}));
vi.mock("@/components/ui/button", () => ({
  Button: (props: { children: ReactNode; onPress: () => void; loading?: boolean }) => (
    <button type="button" data-loading={String(Boolean(props.loading))} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));
vi.mock("@/panels/pane-context", () => ({
  usePaneContext: () => ({ serverId: "host-a", target: h.target }),
}));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => h.client }));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) => h.features[feature] === true,
}));

const { setupPanelRegistration } = await import("./setup-panel");
const SetupPanel = setupPanelRegistration.component;

interface FakeClient {
  handlers: ObservationHandlers | null;
  unsubscribe: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
  observeWorkspaceSetup: ReturnType<typeof vi.fn>;
  fetchWorkspaceSetupStatus: ReturnType<typeof vi.fn>;
  runWorkspaceSetup: ReturnType<typeof vi.fn>;
}

function createClient(): FakeClient {
  const client: FakeClient = {
    handlers: null,
    unsubscribe: vi.fn(),
    release: vi.fn(async () => undefined),
    observeWorkspaceSetup: vi.fn(() => ({
      subscribe: (handlers: ObservationHandlers) => {
        client.handlers = handlers;
        return client.unsubscribe;
      },
      release: client.release,
    })),
    fetchWorkspaceSetupStatus: vi.fn(async () => ({ workspaceId: WORKSPACE, snapshot: null })),
    runWorkspaceSetup: vi.fn(async () => ({ error: null })),
  };
  return client;
}

function command(index: number, overrides: Partial<SetupCommand> = {}): SetupCommand {
  return {
    index,
    command: `step-${index}`,
    status: "completed",
    ...overrides,
  } as SetupCommand;
}

function payload(overrides: Partial<SetupPayload> = {}): SetupPayload {
  return {
    status: "running",
    detail: { commands: [], log: "" } as unknown as SetupPayload["detail"],
    error: null,
    ...overrides,
  };
}

function detail(commands: SetupCommand[], log = ""): SetupPayload["detail"] {
  return { commands, log } as unknown as SetupPayload["detail"];
}

function seed(snapshot: SetupPayload): void {
  act(() => {
    useWorkspaceSetupStore
      .getState()
      .applySnapshot({ serverId: SERVER, workspaceId: WORKSPACE, snapshot });
  });
}

function client(): FakeClient {
  return h.client as FakeClient;
}

function status(): string | null {
  return screen.getByTestId("workspace-setup-status").textContent;
}

function row(name: string): HTMLElement {
  return screen.getByText(name).closest('[role="button"]') as HTMLElement;
}

/** Whether a command's detail (its log) is showing under its row. */
function isOpen(name: string): boolean {
  return row(name).parentElement!.querySelector('[data-testid="workspace-setup-log"]') !== null;
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.client = createClient();
  h.active = true;
  h.appVisible = true;
  h.features = { workspaceSetupObservation: true, workspaceSetupRun: true };
  h.target = { kind: "setup", workspaceId: WORKSPACE };
});

afterEach(() => {
  cleanup();
  useWorkspaceSetupStore.getState().clearServer(SERVER);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("setup tab descriptor", () => {
  function describeTab(): PanelDescriptor {
    let descriptor: PanelDescriptor | null = null;
    function Probe() {
      descriptor = setupPanelRegistration.useDescriptor(
        { kind: "setup", workspaceId: WORKSPACE },
        { serverId: SERVER, workspaceId: WORKSPACE, tabId: "tab-1" },
      );
      return null;
    }
    render(<Probe />);
    return descriptor!;
  }

  it("is a plain workspace setup tab before any status is known", () => {
    expect(describeTab()).toMatchObject({
      label: "workspace.setup.descriptor.label",
      subtitle: "workspace.setup.descriptor.workspace",
      tooltip: "workspace.setup.descriptor.workspace",
      titleState: "ready",
      icon: SquareTerminal,
      statusBucket: null,
    });
  });

  it("shows the running loader while setup runs", () => {
    seed(payload({ status: "running" }));

    expect(describeTab()).toMatchObject({ icon: SquareTerminal, statusBucket: "running" });
  });

  it.each([
    ["completed", "workspace.setup.descriptor.completed", CheckCircle2],
    ["failed", "workspace.setup.descriptor.failed", CircleAlert],
    ["blocked", "workspace.setup.descriptor.blocked", CircleAlert],
  ] as const)("describes a %s setup", (setupStatus, subtitle, icon) => {
    seed(payload({ status: setupStatus, detail: detail([command(1)]) }));

    expect(describeTab()).toMatchObject({ subtitle, tooltip: subtitle, icon, statusBucket: null });
  });
});

describe("SetupPanel status feed", () => {
  it("refuses a tab that is not a setup tab", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.target = { kind: "terminal" };

    expect(() => render(<SetupPanel />)).toThrow(/requires setup target/);
  });

  it("waits for setup while nothing is known and follows the observed snapshot", () => {
    render(<SetupPanel />);

    expect(status()).toBe("workspace.setup.status.waiting");
    expect(screen.getByText("workspace.setup.waiting")).toBeTruthy();
    expect(client().observeWorkspaceSetup).toHaveBeenCalledWith(WORKSPACE);

    act(() =>
      client().handlers!.snapshot({
        workspaceId: WORKSPACE,
        snapshot: payload({ detail: detail([command(1, { status: "running" })]) }),
      }),
    );

    expect(status()).toBe("workspace.setup.status.running");
    expect(screen.getByText("step-1")).toBeTruthy();
    expect(screen.queryByText("workspace.setup.waiting")).toBeNull();
  });

  it("keeps waiting while a running setup has not reported a command yet", () => {
    seed(payload({ status: "running" }));
    render(<SetupPanel />);

    expect(status()).toBe("workspace.setup.status.running");
    expect(screen.getByText("workspace.setup.waiting")).toBeTruthy();
  });

  it("applies progress for this workspace and ignores other workspaces and messages", () => {
    render(<SetupPanel />);
    const handlers = client().handlers!;

    act(() => {
      handlers.snapshot({
        workspaceId: "workspace-b",
        snapshot: payload({ status: "failed", error: "other workspace" }),
      });
      handlers.update({
        type: "workspace.setup.progress",
        payload: { workspaceId: "workspace-b", ...payload({ status: "failed" }) },
      });
      handlers.update({
        type: "workspace_setup_status",
        payload: { workspaceId: WORKSPACE, ...payload({ status: "failed" }) },
      });
    });
    expect(status()).toBe("workspace.setup.status.waiting");

    act(() =>
      handlers.update({
        type: "workspace.setup.progress",
        payload: {
          workspaceId: WORKSPACE,
          ...payload({ status: "completed", detail: detail([command(1)]) }),
        },
      }),
    );
    expect(status()).toBe("workspace.setup.status.completed");
  });

  it("stops observing when the tab closes and drops anything delivered afterwards", () => {
    const view = render(<SetupPanel />);
    const handlers = client().handlers!;

    view.unmount();

    expect(client().unsubscribe).toHaveBeenCalledTimes(1);
    expect(client().release).toHaveBeenCalledTimes(1);

    handlers.snapshot({ workspaceId: WORKSPACE, snapshot: payload({ status: "failed" }) });
    handlers.update({
      type: "workspace.setup.progress",
      payload: { workspaceId: WORKSPACE, ...payload({ status: "failed" }) },
    });
    expect(useWorkspaceSetupStore.getState().snapshots[`${SERVER}:${WORKSPACE}`]).toBeUndefined();
  });

  it.each([
    ["the tab is in the background", () => (h.active = false)],
    ["the app is not visible", () => (h.appVisible = false)],
  ])("does not observe while %s", (_name, arrange) => {
    arrange();
    render(<SetupPanel />);

    expect(client().observeWorkspaceSetup).not.toHaveBeenCalled();
    expect(client().fetchWorkspaceSetupStatus).not.toHaveBeenCalled();
  });

  it("shows the cached status without a host connection", () => {
    h.client = null;
    seed(payload({ status: "completed" }));
    render(<SetupPanel />);

    expect(status()).toBe("workspace.setup.status.completed");
    expect(screen.getByText("workspace.setup.empty.noCommands")).toBeTruthy();
  });

  it("fetches the status once from a host that cannot stream it", async () => {
    h.features.workspaceSetupObservation = false;
    client().fetchWorkspaceSetupStatus.mockResolvedValue({
      workspaceId: WORKSPACE,
      snapshot: payload({ status: "failed", error: "clone failed" }),
    });
    render(<SetupPanel />);
    await settle();

    expect(client().fetchWorkspaceSetupStatus).toHaveBeenCalledWith(WORKSPACE);
    expect(client().observeWorkspaceSetup).not.toHaveBeenCalled();
    expect(status()).toBe("workspace.setup.status.failed");
    expect(screen.getByText("clone failed")).toBeTruthy();
  });

  it("ignores a fetched status that answers for another workspace", async () => {
    h.features.workspaceSetupObservation = false;
    client().fetchWorkspaceSetupStatus.mockResolvedValue({
      workspaceId: "workspace-b",
      snapshot: payload({ status: "failed" }),
    });
    render(<SetupPanel />);
    await settle();

    expect(status()).toBe("workspace.setup.status.waiting");
  });

  it("keeps waiting when the status fetch fails or lands after the tab closed", async () => {
    h.features.workspaceSetupObservation = false;
    client().fetchWorkspaceSetupStatus.mockRejectedValueOnce(new Error("offline"));
    const failed = render(<SetupPanel />);
    await settle();
    expect(status()).toBe("workspace.setup.status.waiting");
    failed.unmount();

    let answer: (response: unknown) => void = () => {};
    client().fetchWorkspaceSetupStatus.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const closed = render(<SetupPanel />);
    closed.unmount();
    answer({ workspaceId: WORKSPACE, snapshot: payload({ status: "failed" }) });
    await settle();

    expect(useWorkspaceSetupStore.getState().snapshots[`${SERVER}:${WORKSPACE}`]).toBeUndefined();
  });
});

describe("SetupPanel commands", () => {
  it("says so when a completed setup had nothing to run", () => {
    seed(payload({ status: "completed" }));
    render(<SetupPanel />);

    expect(screen.getByText("workspace.setup.empty.noCommands")).toBeTruthy();
    expect(screen.queryByTestId("workspace-setup-log")).toBeNull();
  });

  it("expands the running command with the live log and shows each duration", () => {
    seed(
      payload({
        detail: detail(
          [
            command(1, { durationMs: 500 }),
            command(2, { durationMs: 12_400 }),
            command(3, { durationMs: 125_000 }),
            command(4, { status: "running" }),
          ],
          "fetching 10%\rfetching 100%\ndone",
        ),
      }),
    );
    render(<SetupPanel />);

    expect(screen.getByText("500ms")).toBeTruthy();
    expect(screen.getByText("12s")).toBeTruthy();
    expect(screen.getByText("2m 5s")).toBeTruthy();
    expect(isOpen("step-4")).toBe(true);
    expect(isOpen("step-1")).toBe(false);
    expect(screen.getAllByTestId("workspace-setup-log")).toHaveLength(1);
    expect(screen.getByTestId("workspace-setup-log").textContent).toBe("fetching 100%\ndone");
    expect(within(row("step-4")).getByTestId("spinner")).toBeTruthy();
  });

  it("lets the automatically expanded command be collapsed and reopened", () => {
    seed(payload({ status: "completed", detail: detail([command(1), command(2)], "all good") }));
    render(<SetupPanel />);
    expect(isOpen("step-2")).toBe(true);

    fireEvent.click(row("step-2"));
    expect(isOpen("step-2")).toBe(false);
    expect(screen.queryByTestId("workspace-setup-log")).toBeNull();

    fireEvent.click(row("step-2"));
    expect(isOpen("step-2")).toBe(true);
    expect(screen.getByTestId("workspace-setup-log").textContent).toBe("all good");
  });

  it("opens an earlier command on request, showing its own log or that it had none", () => {
    seed(
      payload({
        status: "completed",
        detail: detail(
          [
            command(1, { log: "installed 12 packages" } as Partial<SetupCommand>),
            command(2),
            command(3),
          ],
          "last log",
        ),
      }),
    );
    render(<SetupPanel />);

    fireEvent.click(row("step-1"));
    fireEvent.click(row("step-2"));

    const logs = screen.getAllByTestId("workspace-setup-log").map((log) => log.textContent);
    expect(logs).toEqual(["installed 12 packages", "workspace.setup.log.noOutput", "last log"]);

    fireEvent.click(row("step-1"));
    expect(screen.getAllByTestId("workspace-setup-log")).toHaveLength(2);
  });

  it("keeps a running command with no output open, since there is nothing to toggle", () => {
    seed(payload({ detail: detail([command(1, { status: "running" })]) }));
    render(<SetupPanel />);

    fireEvent.click(row("step-1"));

    expect(isOpen("step-1")).toBe(true);
    expect(screen.getByTestId("workspace-setup-log").textContent).toBe(
      "workspace.setup.log.noOutput",
    );
  });

  it("shows the failure once, inside the failed command", () => {
    seed(
      payload({
        status: "failed",
        error: "exit code 1",
        detail: detail([command(1), command(2, { status: "failed" })], "npm ERR!"),
      }),
    );
    render(<SetupPanel />);

    expect(status()).toBe("workspace.setup.status.failed");
    expect(screen.getAllByText("exit code 1")).toHaveLength(1);
    expect(screen.getByTestId("workspace-setup-log").textContent).toBe("npm ERR!");

    fireEvent.click(row("step-2"));
    expect(screen.queryByText("exit code 1")).toBeNull();
  });

  it("shows a failure that no command owns below the list, with any stray log", () => {
    seed(
      payload({ status: "failed", error: "worktree missing", detail: detail([], "git: fatal") }),
    );
    render(<SetupPanel />);

    expect(screen.getByTestId("workspace-setup-log").textContent).toBe("git: fatal");
    expect(screen.getByText("worktree missing")).toBeTruthy();
  });
});

describe("SetupPanel blocked setup", () => {
  const blockedSource = {
    kind: "change_request" as const,
    forge: "github",
    number: 12,
    headRepository: "fork/ait",
  };

  it("explains why setup was held back and runs it on request", async () => {
    seed(payload({ status: "blocked", blockedSource }));
    render(<SetupPanel />);

    const notice = screen.getByTestId("workspace-setup-blocked");
    expect(status()).toBe("workspace.setup.status.blocked");
    expect(notice.textContent).toContain("workspace.setup.blocked.title");
    expect(notice.textContent).toContain(
      'workspace.setup.blocked.description {"repository":"fork/ait"}',
    );

    fireEvent.click(screen.getByText("workspace.setup.blocked.run"));
    await settle();

    expect(client().runWorkspaceSetup).toHaveBeenCalledWith(WORKSPACE);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("shows the busy state while the run request is out", async () => {
    let finish: (response: { error: string | null }) => void = () => {};
    client().runWorkspaceSetup.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    seed(payload({ status: "blocked", blockedSource }));
    render(<SetupPanel />);
    const run = screen.getByText("workspace.setup.blocked.run");

    fireEvent.click(run);
    expect(run.getAttribute("data-loading")).toBe("true");

    finish({ error: null });
    await settle();
    expect(run.getAttribute("data-loading")).toBe("false");
  });

  it("reports the host's refusal to run setup", async () => {
    client().runWorkspaceSetup.mockResolvedValue({ error: "setup is not allowed" });
    seed(payload({ status: "blocked", blockedSource }));
    render(<SetupPanel />);

    fireEvent.click(screen.getByText("workspace.setup.blocked.run"));
    await settle();

    expect(screen.getByText("setup is not allowed")).toBeTruthy();
  });

  it("falls back to a generic message when the failure carries no message", async () => {
    client().runWorkspaceSetup.mockRejectedValue("nope");
    seed(payload({ status: "blocked", blockedSource }));
    render(<SetupPanel />);

    fireEvent.click(screen.getByText("workspace.setup.blocked.run"));
    await settle();

    expect(screen.getByText("workspace.setup.blocked.runFailed")).toBeTruthy();
  });

  it("offers no run button on a host that cannot run setup on request", () => {
    h.features.workspaceSetupRun = false;
    seed(payload({ status: "blocked", blockedSource }));
    render(<SetupPanel />);

    expect(screen.getByTestId("workspace-setup-blocked")).toBeTruthy();
    expect(screen.queryByText("workspace.setup.blocked.run")).toBeNull();
  });

  it("does nothing when asked to run without a host connection", async () => {
    seed(payload({ status: "blocked", blockedSource }));
    const view = render(<SetupPanel />);
    const connected = client();
    h.client = null;
    view.rerender(<SetupPanel />);

    fireEvent.click(screen.getByText("workspace.setup.blocked.run"));
    await settle();

    expect(connected.runWorkspaceSetup).not.toHaveBeenCalled();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });
});
