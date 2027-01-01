// @vitest-environment jsdom
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { HubShare } from "@ait/client/internal/hub";
import type { ShareSetting } from "@ait/protocol/messages";
import type { ShareResourceTarget } from "@/components/sharing/share-manager-sheet";
import { queryClient } from "@/data/query-client";
import { i18n } from "@/i18n/i18next";
import { useHubServices } from "@/runtime/hub-service-store";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { WorkspaceSettingsScreen } from "./workspace-settings-screen";

const state = vi.hoisted(() => ({
  listShares: vi.fn<DaemonClient["listShares"]>(),
  experimental: true,
  supported: true,
  onOpenChat: vi.fn(),
  status: "online",
  grant: "operate" as ShareSetting["permission"] | undefined,
  scope: undefined as ShareSetting["resourceKind"] | undefined,
  workspaces: new Map<string, Partial<WorkspaceDescriptor>>(),
}));

vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { experimentalFeatures: state.experimental } }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => state.supported }));
vi.mock("@/bots/workspace-bot-tab", () => ({
  WorkspaceBotSettings: ({
    onConfigured,
    workspaceId,
  }: {
    onConfigured: () => void;
    workspaceId: string;
  }) => (
    <div data-testid="bot-editor">
      <button onClick={onConfigured}>{workspaceId}</button>
    </div>
  ),
}));
vi.mock("./super-workspace-projects-section", () => ({
  SuperWorkspaceProjectsSection: (props: Record<string, unknown>) => (
    <div data-testid="projects-section">{JSON.stringify(props)}</div>
  ),
}));
vi.mock("@/components/sharing/share-manager-sheet", () => ({
  ShareManagerSheet: ({ target }: { target: ShareResourceTarget | null }) =>
    target ? <div data-testid="manager">{JSON.stringify(target)}</div> : null,
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspace: (serverId: string, id: string) => state.workspaces.get(`${serverId}/${id}`),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [
    { serverId: "host", label: "Studio" },
    {
      serverId: "shared:grant",
      label: "Lee · Studio",
      connections: [
        {
          type: "accountRelay",
          shareId: "grant",
          sharePermission: state.grant,
          shareResourceKind: state.scope,
        },
      ],
    },
  ],
  isSharedResourceHost: (host: { serverId: string }) => host.serverId.startsWith("shared:"),
  sharedResourceServerId: (id: string) => `shared:${id}`,
  useHostRuntimeConnectionStatus: () => state.status,
  getHostRuntimeStore: () => ({
    getClient: () => ({ listShares: state.listShares }),
  }),
}));

function share(id: string, overrides: Partial<ShareSetting> = {}): ShareSetting {
  return {
    settingId: id,
    resourceKind: "workspace",
    resourceKey: "ws",
    audience: "people",
    permission: "operate",
    state: "accepted",
    shareId: id,
    recipients: [],
    missingRecipients: [],
    ...overrides,
  };
}

function show(serverId = "host", workspaceId = "ws", interactive = true) {
  return render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceSettingsScreen
        serverId={serverId}
        workspaceId={workspaceId}
        interactive={interactive}
        onOpenChat={state.onOpenChat}
      />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  queryClient.clear();
  state.listShares.mockReset().mockResolvedValue({ requestId: "list", groups: [], shares: [] });
  state.experimental = true;
  state.supported = true;
  state.onOpenChat.mockClear();
  state.status = "online";
  state.grant = "operate";
  state.scope = undefined;
  state.workspaces.clear();
  const workspace = {
    id: "ws",
    name: "Review",
    projectId: "p",
    projectDisplayName: "Project A",
    workspaceKind: "local_checkout" as const,
    workspaceDirectory: "/repo",
  };
  state.workspaces.set("host/ws", workspace);
  state.workspaces.set("shared:grant/ws", workspace);
  useHubServices.setState({ snapshot: null });
});
afterEach(cleanup);

const SUPER_WORKSPACE: WorkspaceDescriptor["superWorkspace"] = { members: [] };
const ISOLATED_DIRECTORY = { sourceDirectory: "/work/notes" };

describe("workspace settings", () => {
  it.each([
    [{ workspaceKind: "directory" }, "Local", "local"],
    [{ workspaceKind: "worktree" }, "Worktree", "worktree"],
    [
      { workspaceKind: "worktree", sandbox: "worktree_writes" },
      "Sandboxed worktree",
      "sandboxedWorktree",
    ],
    [{ workspaceKind: "directory", superWorkspace: SUPER_WORKSPACE }, "Super workspace", "local"],
    [
      { workspaceKind: "directory", isolatedDirectory: ISOLATED_DIRECTORY },
      "Isolated copy",
      "isolatedDirectory",
    ],
    [
      {
        workspaceKind: "directory",
        isolatedDirectory: ISOLATED_DIRECTORY,
        sandbox: "worktree_writes",
      },
      "Sandboxed copy",
      "sandboxedDirectory",
    ],
    [{ readOnly: true }, "Read-only", "readOnly"],
    [{ readOnly: true, sandbox: "worktree_writes" }, "Read-only", "readOnly"],
  ] as const)(
    "shows the registered isolation for %o even with a shared path",
    async (flags, label, policy) => {
      state.workspaces.set("host/other", {
        ...state.workspaces.get("host/ws"),
        id: "other",
        ...flags,
      });
      show("host", "other");
      expect(screen.getByText("/repo")).toBeTruthy();
      expect(screen.getByText(label)).toBeTruthy();
      expect(screen.getByText(i18n.t(`workspace.settings.policy.${policy}`))).toBeTruthy();
      expect(Boolean(screen.queryByText("MCP tools"))).toBe(
        policy === "sandboxedWorktree" || policy === "sandboxedDirectory" || policy === "readOnly",
      );
      expect(await screen.findByText("Not shared")).toBeTruthy();
    },
  );

  describe("projects of a super workspace", () => {
    const members = [
      {
        projectId: "p1",
        name: "ait",
        worktreeRoot: "/data/worktrees/holy-gorilla/ait",
        branch: "holy-gorilla",
      },
    ];
    const section = () => JSON.parse(screen.getByTestId("projects-section").textContent!);
    beforeEach(() => {
      for (const [key, workspace] of state.workspaces) {
        state.workspaces.set(key, { ...workspace, superWorkspace: { members } });
      }
    });

    it("follow the isolation level, for a super workspace only", async () => {
      const view = show();
      expect(section()).toEqual({
        serverId: "host",
        workspaceId: "ws",
        members,
        online: true,
        canManage: true,
      });
      const isolation = screen.getByText("Isolation level");
      const sharing = await screen.findByText("Sharing status");
      const projects = screen.getByTestId("projects-section");
      const follows = Node.DOCUMENT_POSITION_FOLLOWING;
      expect(isolation.compareDocumentPosition(projects) & follows).toBeTruthy();
      expect(projects.compareDocumentPosition(sharing) & follows).toBeTruthy();
      view.unmount();

      state.workspaces.set("host/ws", {
        ...state.workspaces.get("host/ws"),
        superWorkspace: undefined,
      });
      show();
      expect(screen.queryByTestId("projects-section")).toBeNull();
      expect(await screen.findByText("Not shared")).toBeTruthy();
    });

    it.each([
      ["node", "operate", true],
      ["node", "viewer", false],
      ["project", "operate", false],
      ["workspace", "operate", false],
      ["agent", "operate", false],
    ] as const)("for a guest of a %s share who can %s: manage %s", (scope, grant, canManage) => {
      state.scope = scope;
      state.grant = grant;
      show("shared:grant");
      expect(section()).toMatchObject({ serverId: "shared:grant", canManage });
    });

    it("stay listed while the host is offline", () => {
      state.status = "offline";
      show();
      expect(section()).toMatchObject({ members, online: false });
    });
  });

  it("shows only applicable shares, with scope, state and effective guest permissions", async () => {
    state.listShares.mockResolvedValue({
      requestId: "list",
      groups: [{ groupId: "dev", name: "Developers", myRole: "member", status: "active" }],
      shares: [
        share("direct"),
        share("project", {
          resourceKind: "project",
          resourceKey: "p",
          audience: "members",
          groupId: "dev",
          recipients: ["a", "b"],
          missingRecipients: ["b"],
        }),
        share("node", { resourceKind: "node", resourceKey: "", state: "pending" }),
        share("failed", {
          state: "rejected",
          code: "group_closed",
          groupId: "closed",
          audience: "group",
        }),
        share("revoked", { state: "revoked" }),
        share("unrelated", { resourceKey: "other" }),
        share("otherProject", { resourceKind: "project", resourceKey: "elsewhere" }),
      ],
    });
    show();
    expect(await screen.findByText("Developers")).toBeTruthy();
    expect(screen.getAllByText("Shared")).toHaveLength(2);
    expect(
      screen.getByText(/Project .*Selected members · 2 .*Members without access · 1/),
    ).toBeTruthy();
    expect(screen.getByText("Waiting for service")).toBeTruthy();
    expect(screen.getByText("group_closed")).toBeTruthy();
    expect(screen.getByText("Additional project access")).toBeTruthy();
    expect(screen.queryByText("Whole-host guests")).toBeNull();
    fireEvent.click(screen.getByText("Share workspace…"));
    expect(JSON.parse(screen.getByTestId("manager").textContent!)).toEqual({
      serverId: "host",
      resourceKey: "ws",
      resourceKind: "workspace",
      displayName: "Review",
      projectName: "Project A",
    });
  });

  it.each(["workspace", "project", "node"] as const)(
    "uses only the current %s grant for guests",
    (resourceKind) => {
      const grant = {
        shareId: "grant",
        groupName: "Reviewers",
        permission: "operate",
        resourceKind,
        resourceKey: { workspace: "ws", project: "p", node: "" }[resourceKind],
      } as HubShare;
      useHubServices.setState({
        snapshot: {
          state: "online",
          linkId: "link",
          centerUrl: "https://center.test",
          methods: [],
          shares: [{ ...grant, shareId: "other", groupName: "Admins" }, grant],
        },
      });
      show("shared:grant");
      expect(screen.getByText("Reviewers")).toBeTruthy();
      expect(screen.getByText(i18n.t("workspace.settings.guestTools"))).toBeTruthy();
      expect(screen.queryByText("Admins")).toBeNull();
      expect(screen.getByText(i18n.t(`sharing.scope.${resourceKind}`))).toBeTruthy();
      expect(Boolean(screen.queryByText("Whole-host guests"))).toBe(resourceKind === "node");
      expect(Boolean(screen.queryByText("Additional project access"))).toBe(
        resourceKind === "project",
      );
      expect(screen.queryByText("Share workspace…")).toBeNull();
      expect(state.listShares).not.toHaveBeenCalled();
    },
  );

  it("uses the Host grant for workspace access and hides legacy permissions before hello", () => {
    const grant = {
      shareId: "grant",
      resourceKind: "workspace",
      resourceKey: "ws",
      groupName: "Reviewers",
      permission: "operate",
    } as HubShare;
    useHubServices.setState({
      snapshot: {
        state: "online",
        linkId: "link",
        centerUrl: "https://center.test",
        methods: [],
        shares: [grant],
      },
    });
    state.grant = undefined;
    const pending = show("shared:grant");
    expect(screen.queryByText(i18n.t("workspace.settings.operate"))).toBeNull();
    pending.unmount();
    state.grant = "viewer";
    show("shared:grant");
    expect(screen.getByText(i18n.t("sharing.permission.viewer"))).toBeTruthy();
    expect(screen.queryByText(i18n.t("workspace.settings.operate"))).toBeNull();
    expect(screen.queryByText(i18n.t("workspace.settings.scopedGuestHint"))).toBeNull();
  });

  it("does not extend an agent share or legacy write hints to a read-only workspace", async () => {
    state.listShares.mockResolvedValue({
      requestId: "list",
      groups: [],
      shares: [
        share("direct", { permission: "viewer" }),
        share("session", { resourceKind: "agent" }),
      ],
    });
    show();
    expect(await screen.findByText("Workspace · Viewer")).toBeTruthy();
    expect(screen.getAllByText("Shared")).toHaveLength(1);
    expect(screen.queryByText(i18n.t("workspace.settings.scopedGuestHint"))).toBeNull();
  });

  it("does not show an unavailable guest grant as owner access", () => {
    show("shared:grant");
    expect(screen.getByText(i18n.t("sharing.loadError"))).toBeTruthy();
    expect(screen.queryByText(i18n.t("workspace.settings.owner"))).toBeNull();
    expect(state.listShares).not.toHaveBeenCalled();
  });

  it("distinguishes errors and unsupported hosts from an empty list, and refreshes", async () => {
    state.listShares
      .mockRejectedValueOnce(new Error("timeout"))
      .mockRejectedValueOnce({ code: "not_implemented" });
    show();
    expect(screen.queryByText("Not shared")).toBeNull();
    expect(await screen.findByText(i18n.t("sharing.loadError"))).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Refresh"));
    expect(await screen.findByText(i18n.t("sharing.unsupported"))).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Refresh"));
    expect(await screen.findByText("Not shared")).toBeTruthy();
  });

  it("hides cached shares while offline and retains the recorded isolation level", async () => {
    state.listShares.mockResolvedValue({ requestId: "list", groups: [], shares: [share("a")] });
    const previous = show();
    expect(await screen.findByText("Shared")).toBeTruthy();
    previous.unmount();
    state.status = "offline";
    show();
    expect(screen.getByText("Local")).toBeTruthy();
    expect(screen.getByText(i18n.t("sharing.hostUnavailable"))).toBeTruthy();
    expect(screen.queryByText("Shared")).toBeNull();
    expect(state.listShares).toHaveBeenCalledOnce();
  });

  it("does not infer an isolation level when the workspace is unavailable", () => {
    show("host", "missing");
    expect(screen.getByText(i18n.t("workspace.route.recovery.unavailableTitle"))).toBeTruthy();
    expect(screen.queryByText("Local")).toBeNull();
    expect(state.listShares).not.toHaveBeenCalled();
  });

  it("keeps the sharing query idle while the pane is inactive", () => {
    show("host", "ws", false);
    expect(state.listShares).not.toHaveBeenCalled();
  });

  it("shows the Bot editor below workspace permissions on the same page", async () => {
    show();
    const editor = await screen.findByTestId("bot-editor");
    const owner = await screen.findByText(i18n.t("workspace.settings.owner"));
    expect(owner.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("workspace-settings").contains(editor)).toBe(true);
    expect(screen.getByText("Not shared")).toBeTruthy();
    expect(screen.getByText("Local")).toBeTruthy();
    expect(screen.queryByTestId("workspace-settings-general")).toBeNull();
    expect(screen.queryByTestId("workspace-settings-bot")).toBeNull();
    fireEvent.click(screen.getByText("ws"));
    expect(state.onOpenChat).toHaveBeenCalledOnce();
  });

  it.each([
    ["host", false, true],
    ["host", true, false],
    ["shared:grant", true, true],
  ] as const)(
    "keeps general settings available when Bot is unavailable on %s (%s, %s)",
    (host, experimental, supported) => {
      state.experimental = experimental;
      state.supported = supported;
      show(host, "ws");
      expect(screen.getByText("Local")).toBeTruthy();
      expect(screen.queryByTestId("bot-editor")).toBeNull();
    },
  );
});
