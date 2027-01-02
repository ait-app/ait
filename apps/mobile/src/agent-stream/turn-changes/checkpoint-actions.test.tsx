// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DaemonClient,
  WorkspaceTurnForkPayload,
  WorkspaceTurnRewindPayload,
} from "@ait/client/internal/daemon-client";
import { ToastApiProvider } from "@/contexts/toast-context";
import type { HostChoice } from "@/hosts/host-groups";
import { i18n } from "@/i18n/i18next";
import { TurnChangesCard } from "./card";

const h = vi.hoisted(() => ({
  supported: true,
  connected: true,
  hosts: [] as unknown[],
  confirm: vi.fn(async (_input: unknown) => true),
  rewind: vi.fn<DaemonClient["rewindWorkspaceTurn"]>(),
  fork: vi.fn<DaemonClient["forkWorkspaceTurn"]>(),
  accept: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "workspaceTurnCheckpoints" && h.supported,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => h.hosts,
  getHostRuntimeStore: () => ({
    getClient: () =>
      h.connected ? { rewindWorkspaceTurn: h.rewind, forkWorkspaceTurn: h.fork } : null,
    acceptWorkspaceSnapshots: h.accept,
  }),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({ navigateToWorkspace: h.navigate }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: h.confirm }));

const toast = { show: vi.fn(), copied: vi.fn(), error: vi.fn() };
const owner: HostChoice = { serverId: "host", label: "Mine" };
const workspace = { serverId: "host", workspaceId: "ws-1" };
const rewound: WorkspaceTurnRewindPayload = { requestId: "r", commit: "c0ffee", error: null };
const forked: WorkspaceTurnForkPayload = {
  requestId: "r",
  error: null,
  workspace: {
    id: "ws-2",
    projectId: "proj",
    projectDisplayName: "server",
    projectRootPath: "/server",
    workspaceDirectory: "/worktrees/fork",
    projectKind: "git",
    workspaceKind: "worktree",
    name: "fork",
    status: "done",
    statusEnteredAt: null,
    activityAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  },
};

function renderCard(input: Partial<Parameters<typeof TurnChangesCard>[0]> = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastApiProvider api={toast}>
        <TurnChangesCard
          changes={{
            key: "turn",
            files: [],
            additions: 0,
            deletions: 0,
            checkpoint: { backend: "worktree", commit: "c0ffee" },
          }}
          cwd="/repo"
          workspace={workspace}
          expanded
          onExpandedChange={vi.fn()}
          onOpenFile={vi.fn()}
          {...input}
        />
      </ToastApiProvider>
    </QueryClientProvider>,
  );
}

const rewindButton = () => screen.getByTestId<HTMLButtonElement>("turn-checkpoint-rewind");
const forkButton = () => screen.getByTestId<HTMLButtonElement>("turn-checkpoint-fork");
const isDisabled = (element: HTMLElement) =>
  element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true";

beforeEach(async () => {
  await i18n.changeLanguage("en");
  h.supported = true;
  h.connected = true;
  h.hosts = [owner];
  h.confirm.mockResolvedValue(true);
  h.rewind.mockResolvedValue(rewound);
  h.fork.mockResolvedValue(forked);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("turn checkpoint actions", () => {
  it("rewinds the files after the user confirms", async () => {
    renderCard();
    fireEvent.click(rewindButton());

    await waitFor(() =>
      expect(toast.show).toHaveBeenCalledWith("Files rewound to this turn", { variant: "success" }),
    );
    expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ destructive: true }));
    expect(h.rewind).toHaveBeenCalledExactlyOnceWith({ workspaceId: "ws-1", commit: "c0ffee" });
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it("leaves the files alone when the user cancels", async () => {
    const answer = Promise.resolve(false);
    h.confirm.mockReturnValue(answer);
    renderCard();
    fireEvent.click(rewindButton());
    await answer;

    expect(h.confirm).toHaveBeenCalledOnce();
    expect(h.rewind).not.toHaveBeenCalled();
  });

  it("explains that an agent still works in the workspace", async () => {
    h.rewind.mockResolvedValue({
      ...rewound,
      commit: null,
      error: "raw host text",
      errorCode: "workspace_busy",
    });
    renderCard();
    fireEvent.click(rewindButton());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(i18n.t("turnChanges.checkpoint.busy")),
    );
    expect(toast.show).not.toHaveBeenCalled();
  });

  it("opens the forked workspace without asking", async () => {
    renderCard();
    fireEvent.click(forkButton());

    await waitFor(() =>
      expect(h.navigate).toHaveBeenCalledWith({ serverId: "host", workspaceId: "ws-2" }),
    );
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.fork).toHaveBeenCalledExactlyOnceWith({
      sourceWorkspaceId: "ws-1",
      commit: "c0ffee",
    });
    expect(h.accept).toHaveBeenCalledWith("host", [expect.objectContaining({ id: "ws-2" })]);
  });

  it("reports a refused fork and stays", async () => {
    h.fork.mockResolvedValue({ requestId: "r", workspace: null, error: "Unknown checkpoint" });
    renderCard();
    fireEvent.click(forkButton());

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Unknown checkpoint"));
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it("allows one use at a time", async () => {
    const { promise, resolve } = Promise.withResolvers<WorkspaceTurnForkPayload>();
    h.fork.mockReturnValue(promise);
    renderCard();
    fireEvent.click(forkButton());

    await waitFor(() => expect(isDisabled(rewindButton())).toBe(true));
    expect(isDisabled(forkButton())).toBe(true);
    resolve(forked);
    await waitFor(() => expect(isDisabled(rewindButton())).toBe(false));
  });

  it("reports a host that disconnected", async () => {
    h.connected = false;
    renderCard();
    fireEvent.click(forkButton());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Host is not connected"));
  });

  it("offers nothing without the feature, the permission, or a checkpoint", () => {
    const absent = () => {
      expect(screen.queryByTestId("turn-checkpoint-actions")).toBeNull();
      cleanup();
    };
    renderCard({ workspace: null });
    absent();
    renderCard({ expanded: false });
    absent();
    renderCard({ changes: { key: "turn", files: [], additions: 0, deletions: 0 } });
    absent();
    renderCard({
      changes: {
        key: "turn",
        files: [],
        additions: 0,
        deletions: 0,
        checkpoint: { backend: "worktree", commit: "" },
      },
    });
    absent();
    h.supported = false;
    renderCard();
    absent();
    h.supported = true;
    h.hosts = [];
    renderCard();
    absent();
  });
});
