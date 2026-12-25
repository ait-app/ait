// @vitest-environment jsdom
import { SUPER_WORKSPACE_PROJECT_KEY } from "@ait/protocol/super-workspace";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient, SuperWorkspaceMemberPayload } from "@ait/client/internal/daemon-client";
import type { ComboboxProps } from "@/components/ui/combobox";
import { ToastApiProvider } from "@/contexts/toast-context";
import { i18n } from "@/i18n/i18next";
import type { HostProjectListItem } from "@/projects/host-projects";
import { SuperWorkspaceProjectsSection } from "./super-workspace-projects-section";

const h = vi.hoisted(() => ({
  supported: true,
  connected: true,
  projects: [] as unknown[],
  confirm: vi.fn(async (_input: unknown) => true),
  add: vi.fn<DaemonClient["addSuperWorkspaceMember"]>(),
  remove: vi.fn<DaemonClient["removeSuperWorkspaceMember"]>(),
  accept: vi.fn(),
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "workspaceSuperMembers" && h.supported,
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () =>
      h.connected ? { addSuperWorkspaceMember: h.add, removeSuperWorkspaceMember: h.remove } : null,
    acceptWorkspaceSnapshots: h.accept,
  }),
}));
vi.mock("@/projects/host-projects", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/projects/host-projects")>()),
  useHostProjects: () => h.projects,
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: h.confirm }));
vi.mock("@/components/ui/combobox", () => ({
  Combobox: ({ open, options, title, onSelect, onOpenChange }: ComboboxProps) =>
    open ? (
      <div role="listbox" aria-label={title}>
        {options.map((option) => (
          <button
            key={option.id}
            role="option"
            title={option.description}
            onClick={() => {
              onSelect(option.id);
              onOpenChange?.(false);
            }}
          >
            {option.label}
          </button>
        ))}
      </div>
    ) : null,
}));

const toast = { show: vi.fn(), copied: vi.fn(), error: vi.fn() };

function project(
  id: string,
  name: string,
  overrides: Partial<HostProjectListItem> = {},
  worktreeSupport: "supported" | "unsupported" = "supported",
): HostProjectListItem {
  return {
    viewKey: id,
    projectKey: id,
    projectName: name,
    projectKind: "git",
    iconWorkingDir: `/code/${id}`,
    hosts: [{ serverId: "host", projectId: id, iconWorkingDir: `/code/${id}`, worktreeSupport }],
    workspaceKeys: [],
    ...overrides,
  };
}

function member(id: string) {
  return {
    projectId: id,
    name: `${id}-dir`,
    worktreeRoot: `/data/worktrees/holy-gorilla/${id}-dir`,
    branch: "holy-gorilla",
  };
}

function workspace(memberIds: string[]): SuperWorkspaceMemberPayload["workspace"] {
  return {
    id: "ws",
    projectId: "super",
    projectDisplayName: "Super Workspaces",
    projectRootPath: "/data/worktrees/.super-workspaces",
    workspaceDirectory: "/data/worktrees/holy-gorilla",
    projectKind: "non_git",
    workspaceKind: "directory",
    name: "holy-gorilla",
    status: "done",
    statusEnteredAt: null,
    activityAt: null,
    archivingAt: null,
    scripts: [],
    superWorkspace: { members: memberIds.map(member) },
  };
}

let queryClient: QueryClient;

function show(
  memberIds: string[],
  props: Partial<React.ComponentProps<typeof SuperWorkspaceProjectsSection>> = {},
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastApiProvider api={toast}>
        <SuperWorkspaceProjectsSection
          serverId="host"
          workspaceId="ws"
          members={memberIds.map(member)}
          online
          canManage
          {...props}
        />
      </ToastApiProvider>
    </QueryClientProvider>,
  );
}

const row = (id: string) => screen.getByTestId(`super-workspace-project-${id}`);
const removeButton = (name: string) => screen.getByRole("button", { name: `Remove ${name}` });
const addButton = () => screen.getByTestId("super-workspace-add-project");
const isDisabled = (element: HTMLElement) =>
  element.getAttribute("aria-disabled") === "true" || element.hasAttribute("disabled");
const updateHost = "Update the host to add or remove projects.";

beforeEach(async () => {
  await i18n.changeLanguage("en");
  queryClient = new QueryClient();
  h.supported = true;
  h.connected = true;
  h.projects = [
    project("super", "Super Workspaces", { projectKey: SUPER_WORKSPACE_PROJECT_KEY }),
    project("p1", "Alpha"),
    project("p2", "Beta"),
    project("p3", "Gamma"),
    project("plain", "Plain folder", {}, "unsupported"),
    project("elsewhere", "Other host", {
      hosts: [
        {
          serverId: "other",
          projectId: "elsewhere",
          iconWorkingDir: "/code/elsewhere",
          worktreeSupport: "supported",
        },
      ],
    }),
  ];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("super workspace projects", () => {
  it("names each project, or its directory when the host no longer lists it", () => {
    show(["p1", "gone"]);
    expect(within(row("p1")).getByText("Alpha")).toBeTruthy();
    expect(within(row("p1")).getByText("p1-dir · holy-gorilla")).toBeTruthy();
    expect(within(row("gone")).getByText("gone-dir")).toBeTruthy();
  });

  it("adds one of the host's other Git projects and stores the updated workspace", async () => {
    let answer: (payload: SuperWorkspaceMemberPayload) => void = () => {};
    h.add.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    show(["p1", "p2"]);
    fireEvent.click(addButton());
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(["Gamma"]);
    expect(options[0]?.title).toBe("/code/p3");
    fireEvent.click(options[0]!);

    await waitFor(() => expect(h.add).toHaveBeenCalledWith({ workspaceId: "ws", projectId: "p3" }));
    expect(within(addButton()).getByRole("progressbar")).toBeTruthy();
    for (const button of [addButton(), removeButton("Alpha"), removeButton("Beta")]) {
      expect(isDisabled(button)).toBe(true);
    }

    await act(async () =>
      answer({ requestId: "r", workspace: workspace(["p1", "p2", "p3"]), error: null }),
    );
    await waitFor(() => expect(isDisabled(addButton())).toBe(false));
    expect(h.accept).toHaveBeenCalledWith("host", [
      expect.objectContaining({
        id: "ws",
        superWorkspace: { members: ["p1", "p2", "p3"].map(member) },
      }),
    ]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("removes a project only after a warning that names what is lost", async () => {
    h.confirm.mockResolvedValueOnce(false);
    show(["p1", "p2"]);
    await act(async () => fireEvent.click(removeButton("Alpha")));
    expect(h.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Remove Alpha from this workspace?",
        message: expect.stringMatching(
          /p1-dir.*deleted from disk.*uncommitted[^]*holy-gorilla stays/,
        ),
        destructive: true,
      }),
    );
    expect(h.remove).not.toHaveBeenCalled();

    let answer: (payload: SuperWorkspaceMemberPayload) => void = () => {};
    h.remove.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    fireEvent.click(removeButton("Alpha"));
    await waitFor(() =>
      expect(h.remove).toHaveBeenCalledWith({ workspaceId: "ws", projectId: "p1" }),
    );
    expect(within(removeButton("Alpha")).getByRole("progressbar")).toBeTruthy();
    expect(within(removeButton("Beta")).queryByRole("progressbar")).toBeNull();
    expect(isDisabled(removeButton("Beta"))).toBe(true);
    expect(isDisabled(addButton())).toBe(true);
    await act(async () => answer({ requestId: "r", workspace: workspace(["p2"]), error: null }));
    await waitFor(() => expect(h.accept).toHaveBeenCalledTimes(1));
  });

  it("keeps showing an edit that was started before the page was opened again", async () => {
    let answer: (payload: SuperWorkspaceMemberPayload) => void = () => {};
    h.remove.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const view = show(["p1", "p2"]);
    fireEvent.click(removeButton("Alpha"));
    await waitFor(() => expect(h.remove).toHaveBeenCalledTimes(1));
    view.unmount();

    show(["p1", "p2"]);
    expect(within(removeButton("Alpha")).getByRole("progressbar")).toBeTruthy();
    expect(isDisabled(addButton())).toBe(true);
    await act(async () => answer({ requestId: "r", workspace: workspace(["p2"]), error: null }));
    await waitFor(() => expect(isDisabled(addButton())).toBe(false));
    expect(h.accept).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "the host's reason",
      () =>
        h.remove.mockResolvedValue({
          requestId: "r",
          workspace: null,
          error: "Wait for setup to finish.",
          errorCode: "invalid_request",
        }),
      "Wait for setup to finish.",
    ],
    [
      "a refusal without a reason",
      () => h.remove.mockResolvedValue({ requestId: "r", workspace: null, error: null }),
      "Unable to change the projects of this workspace",
    ],
    ["a lost connection", () => h.remove.mockRejectedValue(new Error("Closed")), "Closed"],
    ["a missing connection", () => (h.connected = false), "Host is not connected"],
  ])("reports %s and allows another try", async (_label, arrange, message) => {
    arrange();
    show(["p1", "p2"]);
    fireEvent.click(removeButton("Beta"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
    await waitFor(() => expect(isDisabled(removeButton("Beta"))).toBe(false));
    expect(h.accept).not.toHaveBeenCalled();
  });

  it("keeps the only member, and stops adding at the limit", () => {
    const view = show(["p1"]);
    expect(isDisabled(removeButton("Alpha"))).toBe(true);
    expect(isDisabled(addButton())).toBe(false);
    view.unmount();

    show(Array.from({ length: 16 }, (_, index) => `m${index}`));
    expect(isDisabled(addButton())).toBe(true);
    expect(isDisabled(removeButton("m0-dir"))).toBe(false);
    expect(screen.getByText("A super workspace can hold up to 16 projects.")).toBeTruthy();
  });

  it.each([
    ["the host lacks the feature", { supported: false }, {}, true],
    ["the host is offline", { supported: true }, { online: false }, false],
    ["the guest may not manage the host", { supported: true }, { canManage: false }, false],
    ["an old host is offline", { supported: false }, { online: false }, false],
    ["the guest is on an old host", { supported: false }, { canManage: false }, false],
  ])("is read-only when %s", (_label, { supported }, props, asksForUpdate) => {
    h.supported = supported;
    show(["p1", "p2"], props);
    expect(within(row("p1")).getByText("Alpha")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(Boolean(screen.queryByText(updateHost))).toBe(asksForUpdate);
  });
});
