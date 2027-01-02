// @vitest-environment jsdom
import React from "react";
import { act, cleanup, configure, fireEvent, render, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSnapshotPayload, TerminalProfile } from "@ait/protocol/messages";
import { SUPER_WORKSPACE_PROJECT_KEY } from "@ait/protocol/super-workspace";
import { i18n } from "@/i18n/i18next";
import type { HostProjectListItem } from "@/projects/host-projects";
import type { MessagePayload } from "@/composer/types";
import type { UserComposerAttachment } from "@/attachments/types";
import type { HostProfile } from "@/types/host-connection";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { useWorkspaceDraftSubmissionStore } from "@/stores/workspace-draft-submission-store";
import { buildNewWorkspaceDraftKey } from "@/stores/draft-keys";
import { buildTerminalsQueryKey } from "./workspace/terminals/state";
import { NewWorkspaceScreen, selectRecentSessions } from "./new-workspace-screen";

interface FakeClient {
  isConnected: boolean;
  createWorkspace: ReturnType<typeof vi.fn>;
  createAgent: ReturnType<typeof vi.fn>;
  createTerminal: ReturnType<typeof vi.fn>;
  sendTerminalInput: ReturnType<typeof vi.fn>;
  getBranchSuggestions: ReturnType<typeof vi.fn>;
}

interface ComposerProps {
  inputMode?: string;
  readOnly?: boolean;
  placeholder?: string;
  submitLabel?: string;
  serverId: string;
  cwd: string;
  isSubmitLoading: boolean;
  autoFocusKey?: string;
  attachments: UserComposerAttachment[];
  attachmentScopeKeys?: readonly string[];
  agentControls?: { disabled?: boolean };
  textSource: { getSnapshot: () => string };
  onSubmitMessage: (payload: MessagePayload) => Promise<void>;
  onCreateVoiceAgent?: () => Promise<string | null>;
  onChangeText: (text: string) => void;
  onForgeChangeRequestDetected?: () => void;
  onForgeChangeRequestAutoAttach?: (item: unknown) => void;
}

interface KeyboardHandler {
  handlerId: string;
  actions: readonly string[];
  enabled: boolean;
  handle: () => boolean;
}

// Role queries otherwise compute styles for every ancestor of every element, which dominates
// these tests on a loaded machine. Nothing rendered here is hidden through CSS.
configure({ defaultHidden: true });

const h = vi.hoisted(() => ({
  hosts: [] as unknown[],
  projects: [] as unknown[],
  features: new Map<string, Set<string>>(),
  clients: new Map<string, unknown>(),
  connected: true,
  statuses: new Map<string, string>(),
  runtimeStore: {
    acceptWorkspaceSnapshots: vi.fn(),
    acceptAgentSnapshot: vi.fn(),
  },
  composer: { current: null as unknown },
  composerState: { current: null as unknown },
  draftInput: { current: null as unknown },
  attachments: { current: [] as unknown[] },
  setAttachments: vi.fn(),
  clearDraft: vi.fn(),
  preferences: { current: {} as Record<string, unknown> },
  updatePreferences: vi.fn(),
  terminalProfiles: { current: undefined as unknown },
  navigateToWorkspace: vi.fn(),
  lastSelection: { current: null as unknown },
  lastWorkspace: { current: null as unknown },
  openAddProject: vi.fn(),
  keyboard: { current: null as unknown },
  checkoutStatus: { current: null as unknown },
  checkoutStatusByCwd: new Map<string, unknown>(),
  checkoutStatusInput: { current: null as unknown },
  refreshCheckoutStatus: vi.fn(),
  ensureCheckoutStatus: vi.fn(),
  forgeSearch: { current: { data: undefined as unknown, isFetching: false } },
  forgeSearchInput: { current: null as unknown },
  compact: { current: false },
  pathname: { current: "/new" },
  fullscreen: { current: { chat: false, terminal: false } },
  setFullscreen: vi.fn(),
  launch: { current: null as unknown },
  encodeImages: vi.fn(),
  agents: { current: [] as unknown[] },
  navigateToAgent: vi.fn(),
}));

vi.mock("@/hooks/use-aggregated-agents", () => ({
  useAggregatedAgents: () => ({ agents: h.agents.current }),
}));
vi.mock("@/navigation/navigate-to-agent", () => ({ navigateToAgent: h.navigateToAgent }));
vi.mock("expo-router", () => ({ usePathname: () => h.pathname.current }));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    ...h.runtimeStore,
    getClient: (serverId: string) => h.clients.get(serverId) ?? null,
  }),
  useHosts: () => h.hosts,
  useHostRuntimeClient: (serverId: string) => h.clients.get(serverId) ?? null,
  useHostRuntimeIsConnected: () => h.connected,
  useHostRuntimeConnectionStatuses: () => h.statuses,
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (serverId: string, feature: string) =>
    h.features.get(serverId)?.has(feature) ?? false,
  useHostFeatureMap: (serverIds: string[], feature: string) =>
    new Map(serverIds.map((id) => [id, h.features.get(id)?.has(feature) ?? false])),
}));
vi.mock("@/projects/host-projects", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/projects/host-projects")>()),
  useHostProjects: () => h.projects,
}));
vi.mock("@/projects/icons", () => ({
  useProjectIcons: () => new Map<string, string | null>(),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: h.navigateToWorkspace,
  useLastWorkspaceSelection: () => h.lastSelection.current,
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspace: () => h.lastWorkspace.current,
}));
vi.mock("@/hooks/use-open-add-project", () => ({ useOpenAddProject: () => h.openAddProject }));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({
  useKeyboardActionHandler: (input: unknown) => {
    h.keyboard.current = input;
  },
}));
vi.mock("@/hooks/use-form-preferences", () => ({
  useFormPreferences: () => ({
    preferences: h.preferences.current,
    updatePreferences: h.updatePreferences,
  }),
}));
vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => null }));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: { terminalProfiles: h.terminalProfiles.current } }),
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => h.compact.current }));
vi.mock("@/git/use-status-query", () => ({
  useCheckoutStatusQuery: (input: { cwd: string }) => {
    h.checkoutStatusInput.current = input;
    return {
      status: h.checkoutStatusByCwd.get(input.cwd) ?? h.checkoutStatus.current,
      refresh: h.refreshCheckoutStatus,
    };
  },
}));
vi.mock("@/git/checkout-status-cache", () => ({ ensureCheckoutStatus: h.ensureCheckoutStatus }));
vi.mock("@/git/use-forge-search-query", () => ({
  useForgeSearchQuery: (input: unknown) => {
    h.forgeSearchInput.current = input;
    return h.forgeSearch.current;
  },
}));
vi.mock("@/attachments/encode-images", () => ({ encodeImages: h.encodeImages }));
vi.mock("@/composer/draft/input-draft", () => ({
  useAgentInputDraft: (input: unknown) => {
    h.draftInput.current = input;
    return {
      composerState: h.composerState.current,
      attachments: h.attachments.current,
      setAttachments: h.setAttachments,
      clear: h.clearDraft,
      textSource: { getSnapshot: () => "", subscribe: () => () => {} },
      editText: vi.fn(),
      textReplacement: null,
    };
  },
}));
vi.mock("@/composer/editing-session", () => ({
  useComposerEditingSession: (purpose: "chat" | "terminal") => ({
    purpose,
    setFullscreen: (value: boolean) => h.setFullscreen(purpose, value),
  }),
  useComposerFullscreen: (session: { purpose: "chat" | "terminal" }) =>
    h.fullscreen.current[session.purpose],
}));
vi.mock("@/composer", () => ({
  Composer: (props: { inputMode?: string }) => {
    h.composer.current = props;
    return <div data-testid="composer" data-mode={props.inputMode ?? "chat"} />;
  },
}));
vi.mock("@/composer/dock", () => ({
  ComposerDock: ({
    children,
    centered,
    fullscreen,
  }: {
    children: React.ReactNode;
    centered: boolean;
    fullscreen: boolean;
  }) => (
    <div data-testid="composer-dock" data-centered={centered} data-fullscreen={fullscreen}>
      {children}
    </div>
  ),
}));
vi.mock("@/components/file-drop/file-drop-zone", () => ({
  FileDropZone: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/desktop/titlebar-drag-region", () => ({ TitlebarDragRegion: () => null }));
vi.mock("@/components/headers/menu-header", () => ({ SidebarMenuToggle: () => null }));
vi.mock("@/components/headers/screen-header", () => ({
  ScreenHeader: () => <div data-testid="screen-header" />,
}));
vi.mock("@/components/host-status-dot", () => ({ HostStatusDot: () => null }));
// The shared icon stub has no FolderGit2, which the worktree isolation level renders.
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  FolderGit2: () => null,
}));
vi.mock("@/components/project-icon-view", () => ({
  ProjectIconView: ({ initial }: { initial: string }) => (
    <span data-testid="project-icon">{initial}</span>
  ),
}));
vi.mock("@/components/ui/shortcut", () => ({ Shortcut: () => null }));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <div role="tooltip">{children}</div>
  ),
}));
vi.mock("@/components/hosts/host-picker", () => ({
  HostPicker: ({
    children,
    hosts,
    open,
    value,
    onSelect,
    onOpenChange,
    hostOptionTestID,
  }: {
    children: React.ReactNode;
    hosts: { serverId: string; label: string }[];
    open: boolean;
    value: string;
    onSelect: (serverId: string) => void;
    onOpenChange: (open: boolean) => void;
    hostOptionTestID: (serverId: string) => string;
  }) => (
    <div>
      {children}
      {open ? (
        <div data-testid="host-picker" data-value={value}>
          {hosts.map((host) => (
            <button
              key={host.serverId}
              type="button"
              data-testid={hostOptionTestID(host.serverId)}
              onClick={() => onSelect(host.serverId)}
            >
              {host.label}
            </button>
          ))}
          <button type="button" data-testid="host-picker-close" onClick={() => onOpenChange(false)}>
            close
          </button>
        </div>
      ) : null}
    </div>
  ),
}));
vi.mock("@/components/ui/combobox", () => ({
  Combobox: ({
    title,
    open,
    options,
    value,
    onSelect,
    onOpenChange,
    onSearchQueryChange,
    emptyText,
    renderOption,
    footer,
  }: {
    title: string;
    open: boolean;
    options: { id: string; label: string }[];
    value: string;
    onSelect: (id: string) => void;
    onOpenChange: (open: boolean) => void;
    onSearchQueryChange?: (query: string) => void;
    emptyText?: string;
    renderOption: (input: {
      option: { id: string; label: string };
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => React.ReactNode;
    footer?: React.ReactNode;
  }) =>
    open ? (
      <div role="dialog" aria-label={title}>
        <input
          aria-label={`${title} search`}
          onChange={(event) => onSearchQueryChange?.(event.target.value)}
        />
        {options.length === 0 ? <p>{emptyText}</p> : null}
        {options.map((option) => (
          <React.Fragment key={option.id}>
            {renderOption({
              option,
              selected: option.id === value,
              active: false,
              onPress: () => onSelect(option.id),
            })}
          </React.Fragment>
        ))}
        {footer}
        <button type="button" onClick={() => onOpenChange(false)}>
          Close {title}
        </button>
      </div>
    ) : null,
  ComboboxItem: ({
    testID,
    label,
    description,
    selected,
    disabled,
    onPress,
    trailingSlot,
    leadingSlot,
    accessibilityLabel,
  }: {
    testID: string;
    label: string;
    description?: string;
    selected?: boolean;
    disabled?: boolean;
    onPress: () => void;
    trailingSlot?: React.ReactNode;
    leadingSlot?: React.ReactNode;
    accessibilityLabel?: string;
  }) => (
    <button
      type="button"
      data-testid={testID}
      aria-label={accessibilityLabel}
      aria-selected={selected ?? false}
      disabled={disabled}
      onClick={onPress}
    >
      {leadingSlot}
      <span>{label}</span>
      {description ? <small>{description}</small> : null}
      {trailingSlot}
    </button>
  ),
}));
vi.mock("@/new-workspace-launch/launch-control", () => ({
  LaunchControl: (props: unknown) => {
    h.launch.current = props;
    return <div data-testid="launch-control" />;
  },
}));

function host(serverId: string, label: string, overrides: Partial<HostProfile> = {}): HostProfile {
  return {
    serverId,
    label,
    appearance: {} as HostProfile["appearance"],
    lifecycle: {},
    connections: [],
    preferredConnectionId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function project(
  projectId: string,
  projectName: string,
  serverId = "local",
  worktreeSupport: "supported" | "unsupported" = "supported",
): HostProjectListItem {
  return {
    viewKey: `view-${projectId}`,
    projectKey: null,
    projectName,
    projectKind: worktreeSupport === "supported" ? "git" : "non_git",
    iconWorkingDir: `/work/${projectId}`,
    hosts: [{ serverId, projectId, iconWorkingDir: `/work/${projectId}`, worktreeSupport }],
    workspaceKeys: [],
  };
}

function workspacePayload(id = "ws-1", directory = "/worktrees/ws-1") {
  return {
    id,
    projectId: "p1",
    projectDisplayName: "Alpha",
    projectRootPath: "/work/p1",
    workspaceDirectory: directory,
    projectKind: "git",
    workspaceKind: "worktree",
    name: "ws",
    status: "done",
  };
}

function gitStatus(overrides: Record<string, unknown> = {}) {
  return {
    isGit: true,
    error: null,
    currentBranch: "main",
    upstreamRef: null,
    branchStatus: { headSha: "abc123", hasConflicts: false, remoteRef: null, aheadBehind: null },
    ...overrides,
  };
}

function notGitStatus() {
  return { isGit: false, error: null, currentBranch: null, branchStatus: null };
}

function agentPayload(id = "agent-1"): AgentSnapshotPayload {
  return { id, provider: "codex", cwd: "/worktrees/ws-1" } as unknown as AgentSnapshotPayload;
}

function fakeClient(overrides: Partial<FakeClient> = {}): FakeClient {
  return {
    isConnected: true,
    createWorkspace: vi.fn(async () => ({ workspace: workspacePayload(), agent: agentPayload() })),
    createAgent: vi.fn(async () => agentPayload("shared-agent")),
    createTerminal: vi.fn(async () => ({ terminal: { id: "term-1", name: "zsh" } })),
    sendTerminalInput: vi.fn(),
    getBranchSuggestions: vi.fn(async () => ({ branches: [], branchDetails: [] })),
    ...overrides,
  };
}

function composerState(overrides: Record<string, unknown> = {}) {
  return {
    selectedProvider: "codex",
    selectedMode: "auto",
    effectiveModelId: "gpt-5",
    effectiveThinkingOptionId: "high",
    featureValues: { web: true },
    modelPreset: null,
    workingDir: "/work/p1",
    persistFormPreferences: vi.fn(async () => {}),
    agentControls: { provider: "codex" },
    commandDraftConfig: undefined,
    ...overrides,
  };
}

const profiles: TerminalProfile[] = [
  { id: "claude", name: "Claude", command: "claude", args: ["{{{prompt}}}"] },
  { id: "htop", name: "Htop", command: "htop", args: [] },
] as unknown as TerminalProfile[];

function composer(): ComposerProps {
  return h.composer.current as ComposerProps;
}

let queryClient: QueryClient;

function renderScreen(props: Partial<React.ComponentProps<typeof NewWorkspaceScreen>> = {}) {
  return render(
    <QueryClientProvider client={queryClient}>
      <NewWorkspaceScreen serverId="local" draftId="draft-1" {...props} />
    </QueryClientProvider>,
  );
}

async function submit(payload: Partial<MessagePayload> = {}) {
  await act(async () => {
    await composer().onSubmitMessage({ text: "", attachments: [], cwd: "/work/p1", ...payload });
  });
}

let local: FakeClient;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  local = fakeClient();
  h.hosts = [host("local", "Local")];
  h.projects = [project("p1", "Alpha"), project("p2", "Beta")];
  h.features = new Map([
    ["local", new Set(["workspaceMultiplicity", "forgeSearch", "workspaceSandbox"])],
  ]);
  h.clients = new Map([["local", local]]);
  h.connected = true;
  h.statuses = new Map([["local", "online"]]);
  h.composerState.current = composerState();
  h.attachments.current = [];
  h.preferences.current = {};
  h.terminalProfiles.current = undefined;
  h.lastSelection.current = null;
  h.lastWorkspace.current = null;
  h.checkoutStatus.current = null;
  h.checkoutStatusByCwd = new Map();
  h.forgeSearch.current = { data: undefined, isFetching: false };
  h.compact.current = false;
  h.agents.current = [];
  h.pathname.current = "/new";
  h.fullscreen.current = { chat: false, terminal: false };
  h.updatePreferences.mockResolvedValue({});
  h.encodeImages.mockResolvedValue(undefined);
  h.ensureCheckoutStatus.mockResolvedValue({ currentBranch: "main", upstreamRef: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  useCreateFlowStore.getState().clearAll();
  useWorkspaceDraftSubmissionStore.setState({
    pendingByDraftId: {},
    setupByDraftId: {},
    creationByDraftId: {},
    workspaceCreationByDraftId: {},
  });
});

describe("NewWorkspaceScreen form", () => {
  it("shows the project and isolation controls and hides the host control for a single host", () => {
    const view = renderScreen();
    expect(view.getByText("New workspace")).toBeTruthy();
    const projectTrigger = view.getByTestId("new-workspace-project-picker-trigger");
    expect(within(projectTrigger).getByText("Alpha")).toBeTruthy();
    expect(within(projectTrigger).getByTestId("project-icon").textContent).toBe("AL");
    expect(
      within(view.getByTestId("workspace-create-isolation-trigger")).getByText("Local"),
    ).toBeTruthy();
    expect(view.queryByTestId("host-picker-trigger")).toBeNull();
    // Local isolation creates no worktree, so there is no base ref to choose.
    expect(view.queryByTestId("new-workspace-ref-picker-trigger")).toBeNull();
    expect(view.getByTestId("composer-dock").dataset.centered).toBe("true");
    expect(composer().cwd).toBe("/work/p1");
    expect(composer().serverId).toBe("local");
  });

  it("offers a host control once there are several hosts and leaves out workspace-only grants", () => {
    h.hosts = [
      host("local", "Local"),
      host("remote", "Remote"),
      host("shared:ws", "Guest", {
        connections: [
          {
            type: "accountRelay",
            shareId: "share-1",
            center: "c",
            hostId: "guest-host",
            shareResourceKind: "workspace",
          },
        ] as unknown as HostProfile["connections"],
      }),
    ];
    h.clients.set("remote", fakeClient());
    const view = renderScreen();
    const trigger = view.getByTestId("host-picker-trigger");
    expect(within(trigger).getByText("Local")).toBeTruthy();
    fireEvent.click(trigger);
    expect(view.getByTestId("new-workspace-host-picker-option-remote")).toBeTruthy();
    expect(view.queryByTestId("new-workspace-host-picker-option-shared:ws")).toBeNull();
  });

  it("stacks the controls in rows on compact screens", () => {
    h.compact.current = true;
    const view = renderScreen();
    expect(view.getByTestId("composer-dock").dataset.centered).toBe("false");
    const row = view.getByTestId("new-workspace-ref-picker-row");
    expect(within(row).getByTestId("new-workspace-project-picker-trigger")).toBeTruthy();
    expect(within(row).getByTestId("launch-control")).toBeTruthy();
  });

  it("uses the route project until the host reports its projects", () => {
    h.projects = [];
    const view = renderScreen({
      projectId: "route-project",
      sourceDirectory: "/work/route",
      displayName: " Routed ",
    });
    expect(
      within(view.getByTestId("new-workspace-project-picker-trigger")).getByText("Routed"),
    ).toBeTruthy();
    expect(composer().cwd).toBe("/work/route");
  });

  it("selects another project from the picker and closes it", () => {
    const view = renderScreen();
    fireEvent.click(view.getByTestId("new-workspace-project-picker-trigger"));
    const dialog = view.getByRole("dialog", { name: "Project" });
    const beta = within(dialog).getByTestId("new-workspace-project-picker-option-view-p2");
    expect(within(beta).getByText("/work/p2")).toBeTruthy();
    expect(
      within(dialog)
        .getByTestId("new-workspace-project-picker-option-view-p1")
        .getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.click(beta);
    expect(view.queryByRole("dialog", { name: "Project" })).toBeNull();
    expect(
      within(view.getByTestId("new-workspace-project-picker-trigger")).getByText("Beta"),
    ).toBeTruthy();
    expect(composer().cwd).toBe("/work/p2");
  });

  it("opens the add-project flow for the selected host from the project picker", () => {
    const view = renderScreen();
    fireEvent.click(view.getByTestId("new-workspace-project-picker-trigger"));
    fireEvent.click(view.getByTestId("new-workspace-project-picker-add-project"));
    expect(h.openAddProject).toHaveBeenCalledWith("local");
    expect(view.queryByRole("dialog", { name: "Project" })).toBeNull();
  });

  it("opens the project picker from the keyboard shortcut only when there are projects", () => {
    const view = renderScreen();
    const handler = h.keyboard.current as KeyboardHandler;
    expect(handler.actions).toEqual(["workspace.project.pick"]);
    expect(handler.enabled).toBe(true);
    let handled = false;
    act(() => {
      handled = handler.handle();
    });
    expect(handled).toBe(true);
    expect(view.getByRole("dialog", { name: "Project" })).toBeTruthy();

    cleanup();
    h.projects = [];
    renderScreen();
    expect((h.keyboard.current as KeyboardHandler).enabled).toBe(false);
  });

  it("disables projects without worktree support on hosts that only create worktrees", () => {
    h.features = new Map([["local", new Set<string>()]]);
    h.projects = [project("p1", "Alpha"), project("p2", "Plain", "local", "unsupported")];
    const view = renderScreen();
    // Without workspace multiplicity every workspace is a worktree: no isolation choice.
    expect(view.queryByTestId("workspace-create-isolation-trigger")).toBeNull();
    expect(view.getByTestId("new-workspace-ref-picker-trigger")).toBeTruthy();
    fireEvent.click(view.getByTestId("new-workspace-project-picker-trigger"));
    expect(view.queryByTestId("new-workspace-project-picker-option-view-p2")).toBeNull();
    expect(
      (view.getByTestId("new-workspace-project-picker-option-view-p1") as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("remembers the chosen isolation and offers sandboxing only where the host supports it", () => {
    const view = renderScreen();
    fireEvent.click(view.getByTestId("workspace-create-isolation-trigger"));
    const dialog = view.getByRole("dialog", { name: "Isolation" });
    expect(within(dialog).getByTestId("workspace-create-isolation-local")).toBeTruthy();
    expect(
      within(dialog).getByTestId("workspace-create-isolation-sandboxed-worktree"),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByTestId("workspace-create-isolation-worktree"));
    expect(h.updatePreferences).toHaveBeenCalledWith({ isolation: "worktree" });
    expect(view.queryByRole("dialog", { name: "Isolation" })).toBeNull();
    expect(
      within(view.getByTestId("workspace-create-isolation-trigger")).getByText("New worktree"),
    ).toBeTruthy();
    expect(view.getByTestId("new-workspace-ref-picker-trigger")).toBeTruthy();

    cleanup();
    h.features = new Map([["local", new Set(["workspaceMultiplicity"])]]);
    h.preferences.current = { isolation: "sandboxed-worktree" };
    const unsandboxed = renderScreen();
    // The remembered sandbox level falls back to the strongest level this host supports.
    expect(
      within(unsandboxed.getByTestId("workspace-create-isolation-trigger")).getByText(
        "New worktree",
      ),
    ).toBeTruthy();
    fireEvent.click(unsandboxed.getByTestId("workspace-create-isolation-trigger"));
    expect(unsandboxed.queryByTestId("workspace-create-isolation-sandboxed-worktree")).toBeNull();
  });

  it.each([
    ["sandboxed-worktree", "worktree"],
    ["readonly", "local"],
  ])("requires a new placement for AIT Agent after %s", async (previous, choice) => {
    h.features = new Map([
      ["local", new Set(["workspaceMultiplicity", "workspaceSandbox", "workspaceReadOnly"])],
    ]);
    h.preferences.current = { isolation: previous };
    h.composerState.current = composerState({
      selectedProvider: "ait-agent",
      selectedMode: "review",
    });
    const view = renderScreen();
    expect(view.getByRole("alert").textContent).toContain("AIT Agent");
    await expect(composer().onCreateVoiceAgent?.()).rejects.toThrow("AIT Agent");
    await submit({ text: "keep my draft" });
    expect(local.createWorkspace).not.toHaveBeenCalled();
    expect(local.createAgent).not.toHaveBeenCalled();
    expect(h.updatePreferences).not.toHaveBeenCalledWith({ isolation: choice });
    const menu = within(view.getByRole("dialog", { name: "Isolation" }));
    expect(menu.getByTestId("workspace-create-isolation-local")).toBeTruthy();
    expect(menu.getByTestId("workspace-create-isolation-worktree")).toBeTruthy();
    expect(menu.queryByTestId("workspace-create-isolation-sandboxed-worktree")).toBeNull();
    expect(menu.queryByTestId("workspace-create-isolation-readonly")).toBeNull();
    fireEvent.click(menu.getByTestId(`workspace-create-isolation-${choice}`));
    expect(view.queryByRole("alert")).toBeNull();
    await submit({ text: "keep my draft" });
    expect(local.createWorkspace).toHaveBeenCalledTimes(1);
    const request = local.createWorkspace.mock.calls[0][0];
    expect(request.source.kind).toBe(choice === "local" ? "directory" : "worktree");
    expect(request.source.sandbox).toBeUndefined();
    expect(request.agent.config.provider).toBe("ait-agent");
    expect(request.agent.initialPrompt).toBe("keep my draft");
  });

  it("restores the previous isolation when switching back from AIT Agent", () => {
    h.features = new Map([
      ["local", new Set(["workspaceMultiplicity", "workspaceSandbox", "workspaceReadOnly"])],
    ]);
    const view = renderScreen();
    const trigger = () => view.getByTestId("workspace-create-isolation-trigger");
    fireEvent.click(trigger());
    fireEvent.click(view.getByTestId("workspace-create-isolation-sandboxed-worktree"));
    h.composerState.current = composerState({ selectedProvider: "ait-agent" });
    fireEvent.click(trigger());
    expect(view.queryByTestId("workspace-create-isolation-sandboxed-worktree")).toBeNull();
    expect(view.queryByTestId("workspace-create-isolation-readonly")).toBeNull();
    expect(view.getByRole("alert").textContent).toContain("AIT Agent");
    fireEvent.click(view.getByTestId("workspace-create-isolation-worktree"));
    expect(view.queryByRole("alert")).toBeNull();
    expect(within(trigger()).getByText("New worktree")).toBeTruthy();
    h.composerState.current = composerState({ selectedProvider: "codex" });
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <NewWorkspaceScreen serverId="local" draftId="draft-1" />
      </QueryClientProvider>,
    );
    expect(view.queryByRole("alert")).toBeNull();
    expect(within(trigger()).getByText("Sandboxed worktree")).toBeTruthy();
    fireEvent.click(trigger());
    expect(view.getByTestId("workspace-create-isolation-readonly")).toBeTruthy();
    expect(h.updatePreferences).not.toHaveBeenCalledWith({ isolation: "worktree" });
  });

  it("lets AIT Agent explicitly choose local for a non-Git project", async () => {
    h.projects = [project("p1", "Plain", "local", "unsupported")];
    h.preferences.current = { isolation: "readonly" };
    h.composerState.current = composerState({ selectedProvider: "ait-agent" });
    const view = renderScreen();
    await submit();
    expect(local.createWorkspace).not.toHaveBeenCalled();
    expect(view.queryByTestId("workspace-create-isolation-worktree")).toBeNull();
    fireEvent.click(view.getByTestId("workspace-create-isolation-local"));
    expect(view.queryByTestId("workspace-create-isolation-trigger")).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
    await submit();
    expect(local.createWorkspace.mock.calls[0][0].source.kind).toBe("directory");
  });

  it("keeps the host options for a terminal launch with an inactive AIT draft", () => {
    h.features = new Map([
      ["local", new Set(["workspaceMultiplicity", "workspaceSandbox", "workspaceReadOnly"])],
    ]);
    h.terminalProfiles.current = profiles;
    h.preferences.current = { launchTarget: { kind: "terminal", profileId: "claude" } };
    h.composerState.current = composerState({ selectedProvider: "ait-agent" });
    const view = renderScreen();
    expect(composer().inputMode).toBe("terminal");
    fireEvent.click(view.getByTestId("workspace-create-isolation-trigger"));
    expect(view.getByTestId("workspace-create-isolation-readonly")).toBeTruthy();
    expect(view.getByTestId("workspace-create-isolation-sandboxed-worktree")).toBeTruthy();
  });

  it("offers read-only only where the host supports it, including non-git projects", () => {
    h.features = new Map([["local", new Set(["workspaceMultiplicity", "workspaceReadOnly"])]]);
    h.projects = [project("p1", "Plain", "local", "unsupported")];
    const view = renderScreen();
    fireEvent.click(view.getByTestId("workspace-create-isolation-trigger"));
    const dialog = view.getByRole("dialog", { name: "Isolation" });
    expect(within(dialog).queryByTestId("workspace-create-isolation-worktree")).toBeNull();
    fireEvent.click(within(dialog).getByTestId("workspace-create-isolation-readonly"));
    expect(h.updatePreferences).toHaveBeenCalledWith({ isolation: "readonly" });
    expect(
      within(view.getByTestId("workspace-create-isolation-trigger")).getByText("Read-only"),
    ).toBeTruthy();
    // Read-only keeps the project directory, so there is no base ref to choose.
    expect(view.queryByTestId("new-workspace-ref-picker-trigger")).toBeNull();

    cleanup();
    h.features = new Map([["local", new Set(["workspaceMultiplicity"])]]);
    h.preferences.current = { isolation: "readonly" };
    // A non-git project on a host without read-only support has nothing to choose.
    expect(renderScreen().queryByTestId("workspace-create-isolation-trigger")).toBeNull();

    cleanup();
    h.projects = [project("p1", "Alpha")];
    const unsupported = renderScreen();
    // The remembered read-only level falls back to local where the host cannot confine Agents.
    expect(
      within(unsupported.getByTestId("workspace-create-isolation-trigger")).getByText("Local"),
    ).toBeTruthy();
    fireEvent.click(unsupported.getByTestId("workspace-create-isolation-trigger"));
    expect(unsupported.queryByTestId("workspace-create-isolation-readonly")).toBeNull();
  });

  it("lists the isolation levels the selected directory supports now, whatever its record says", () => {
    h.features = new Map([["local", new Set(["workspaceMultiplicity", "workspaceReadOnly"])]]);
    // Alpha is recorded as a Git project but its repository is gone; Beta was recorded as a
    // plain directory before it became a repository.
    h.projects = [project("p1", "Alpha"), project("p2", "Beta", "local", "unsupported")];
    h.checkoutStatusByCwd = new Map<string, unknown>([
      ["/work/p1", notGitStatus()],
      ["/work/p2", gitStatus()],
    ]);
    const view = renderScreen();
    expect(h.checkoutStatusInput.current).toEqual({
      serverId: "local",
      cwd: "/work/p1",
      refreshOnWatch: true,
    });
    fireEvent.click(view.getByTestId("workspace-create-isolation-trigger"));
    const levels = () =>
      within(view.getByRole("dialog", { name: "Isolation" }))
        .getAllByTestId(/^workspace-create-isolation-/)
        .map((option) => option.getAttribute("data-testid"));
    expect(levels()).toEqual([
      "workspace-create-isolation-local",
      "workspace-create-isolation-readonly",
    ]);
    fireEvent.click(view.getByTestId("workspace-create-isolation-local"));

    fireEvent.click(view.getByTestId("new-workspace-project-picker-trigger"));
    fireEvent.click(view.getByTestId("new-workspace-project-picker-option-view-p2"));
    expect(h.checkoutStatusInput.current).toMatchObject({ cwd: "/work/p2" });
    fireEvent.click(view.getByTestId("workspace-create-isolation-trigger"));
    expect(levels()).toEqual([
      "workspace-create-isolation-local",
      "workspace-create-isolation-worktree",
      "workspace-create-isolation-readonly",
    ]);
  });

  it.each([
    ["worktree", "Isolated copy", undefined],
    ["sandboxed-worktree", "Sandboxed copy", "worktree_writes"],
  ])("copies a directory outside Git for %s, without a base ref", async (level, label, sandbox) => {
    h.projects = [project("p1", "Plain", "local", "unsupported")];
    h.checkoutStatus.current = { ...notGitStatus(), canIsolateDirectory: true };
    h.ensureCheckoutStatus.mockResolvedValue(h.checkoutStatus.current);
    const view = renderScreen();
    const trigger = () => view.getByTestId("workspace-create-isolation-trigger");
    fireEvent.click(trigger());
    fireEvent.click(view.getByTestId(`workspace-create-isolation-${level}`));
    expect(within(trigger()).getByText(label)).toBeTruthy();
    expect(view.queryByTestId("new-workspace-ref-picker-trigger")).toBeNull();
    await submit();
    const { source } = local.createWorkspace.mock.calls[0][0];
    expect(source).toMatchObject({ kind: "worktree", cwd: "/work/p1", projectId: "p1" });
    expect(source.sandbox).toBe(sandbox);
    expect(source.refName).toBeUndefined();
    expect(source.action).toBeUndefined();
  });

  it("reads the directory again when the selected project is picked again", () => {
    const view = renderScreen();
    fireEvent.click(view.getByTestId("new-workspace-project-picker-trigger"));
    // A different project is read through its own directory, not through this request.
    fireEvent.click(view.getByTestId("new-workspace-project-picker-option-view-p2"));
    expect(h.refreshCheckoutStatus).not.toHaveBeenCalled();
    fireEvent.click(view.getByTestId("new-workspace-project-picker-trigger"));
    fireEvent.click(view.getByTestId("new-workspace-project-picker-option-view-p2"));
    expect(h.refreshCheckoutStatus).toHaveBeenCalledTimes(1);
  });

  it("keeps the recorded levels while the selected directory is still being read", () => {
    h.projects = [project("p1", "Alpha"), project("p2", "Plain", "local", "unsupported")];
    const view = renderScreen();
    fireEvent.click(view.getByTestId("workspace-create-isolation-trigger"));
    expect(view.getByTestId("workspace-create-isolation-worktree")).toBeTruthy();
    fireEvent.click(view.getByTestId("workspace-create-isolation-local"));
    fireEvent.click(view.getByTestId("new-workspace-project-picker-trigger"));
    fireEvent.click(view.getByTestId("new-workspace-project-picker-option-view-p2"));
    // A plain directory on a host without read-only support has nothing to choose.
    expect(view.queryByTestId("workspace-create-isolation-trigger")).toBeNull();
  });

  it("creates a local workspace when a remembered worktree choice no longer fits the directory", async () => {
    h.preferences.current = { isolation: "worktree" };
    h.features = new Map([["local", new Set(["workspaceMultiplicity", "workspaceReadOnly"])]]);
    const view = renderScreen();
    expect(
      within(view.getByTestId("workspace-create-isolation-trigger")).getByText("New worktree"),
    ).toBeTruthy();

    // The read arrives: the repository has no commit to branch a worktree from.
    h.checkoutStatus.current = gitStatus({
      branchStatus: { headSha: null, hasConflicts: false, remoteRef: null, aheadBehind: null },
    });
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <NewWorkspaceScreen serverId="local" draftId="draft-1" />
      </QueryClientProvider>,
    );
    expect(
      within(view.getByTestId("workspace-create-isolation-trigger")).getByText("Local"),
    ).toBeTruthy();
    expect(view.queryByTestId("new-workspace-ref-picker-trigger")).toBeNull();
    await submit();
    expect(local.createWorkspace.mock.calls[0][0].source.kind).toBe("directory");
    // The remembered choice is kept for the next project that can host a worktree.
    expect(h.updatePreferences).not.toHaveBeenCalledWith({ isolation: "local" });
  });

  it("locks every control while a draft handoff to a workspace is in flight", () => {
    useCreateFlowStore.getState().setPending({
      serverId: "local",
      draftId: "draft-1",
      workspaceId: "ws-1",
      agentId: null,
      clientMessageId: "draft-1:initial-message",
      text: "hi",
      timestamp: 1,
    });
    const view = renderScreen();
    expect(composer().isSubmitLoading).toBe(true);
    expect(composer().agentControls?.disabled).toBe(true);
    expect(composer().attachmentScopeKeys).toEqual([]);
    expect(
      (view.getByTestId("new-workspace-project-picker-trigger") as HTMLButtonElement).getAttribute(
        "aria-disabled",
      ),
    ).toBe("true");
    expect((h.launch.current as { disabled: boolean }).disabled).toBe(true);
  });

  it("scopes draft context attachments to the draft when no handoff is running", () => {
    renderScreen();
    expect(composer().attachmentScopeKeys).toEqual(["workspace-attachments:draft=draft-1"]);
    expect(composer().agentControls?.disabled).toBe(false);
  });

  it("hides the header while the mounted composer is fullscreen", () => {
    const view = renderScreen();
    expect(view.getByTestId("screen-header")).toBeTruthy();
    cleanup();
    h.fullscreen.current = { chat: true, terminal: false };
    const fullscreen = renderScreen();
    expect(fullscreen.queryByTestId("screen-header")).toBeNull();
    expect(fullscreen.getByTestId("composer-dock").dataset.fullscreen).toBe("true");
  });

  it("seeds the composer from a forked draft's setup", () => {
    useWorkspaceDraftSubmissionStore.getState().setDraftSetup({
      draftId: "draft-1",
      setup: {
        provider: "claude",
        cwd: "/work/p1/sub",
        modeId: "plan",
        model: "opus",
        thinkingOptionId: null,
        featureValues: { fast: true },
      },
      sourceDirectory: "/work/p1",
    });
    renderScreen();
    const input = h.draftInput.current as {
      draftKey: string;
      composer: Record<string, unknown>;
    };
    expect(input.draftKey).toBe(buildNewWorkspaceDraftKey("draft-1"));
    expect(input.composer).toMatchObject({
      initialServerId: "local",
      initialValues: { provider: "claude", modeId: "plan", model: "opus", thinkingOptionId: null },
      initialFeatureValues: { fast: true },
      lockedWorkingDir: "/work/p1",
    });
  });
});

function recentAgent(id: string, minutesAgo: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    serverId: "local",
    workspaceId: `ws-${id}`,
    title: `Session ${id}`,
    lastActivityAt: new Date(Date.now() - minutesAgo * 60_000),
    archivedAt: null,
    projectPlacement: { projectName: "Alpha" },
    ...overrides,
  };
}

describe("NewWorkspaceScreen recent sessions", () => {
  it("keeps the controls above the composer and the recent list under it", () => {
    h.agents.current = [recentAgent("a", 5)];
    const view = renderScreen();
    const dock = view.getByTestId("composer-dock");
    const composerNode = view.getByTestId("composer");
    const row = view.getByTestId("new-workspace-ref-picker-row");
    const recent = view.getByTestId("new-workspace-recent");
    expect(
      composerNode.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
    expect(
      composerNode.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(dock.contains(row)).toBe(true);
  });

  it("lists the three most recently active sessions and opens one", () => {
    h.agents.current = [
      recentAgent("old", 600),
      recentAgent("a", 5),
      recentAgent("b", 30),
      recentAgent("c", 90),
    ];
    const view = renderScreen();
    const recent = view.getByTestId("new-workspace-recent");
    expect(within(recent).getByText("Recent")).toBeTruthy();
    expect(within(recent).queryByText("Session old")).toBeNull();
    expect(
      within(recent)
        .getAllByRole("button")
        .map((node) => node.textContent),
    ).toEqual([
      expect.stringContaining("Session a"),
      expect.stringContaining("Session b"),
      expect.stringContaining("Session c"),
    ]);
    fireEvent.click(view.getByTestId("new-workspace-recent-local-b"));
    expect(h.navigateToAgent).toHaveBeenCalledExactlyOnceWith({
      serverId: "local",
      agentId: "b",
      workspaceId: "ws-b",
      pin: true,
    });
  });

  it("hides the section without sessions", () => {
    const view = renderScreen();
    expect(view.queryByTestId("new-workspace-recent")).toBeNull();
  });

  it("leaves the recent list out on compact screens", () => {
    h.compact.current = true;
    h.agents.current = [recentAgent("a", 5)];
    const view = renderScreen();
    expect(view.queryByTestId("new-workspace-recent")).toBeNull();
  });

  it("skips archived sessions when choosing", () => {
    const picked = selectRecentSessions([
      recentAgent("x", 1, { archivedAt: new Date() }),
      recentAgent("y", 2),
    ] as never);
    expect(picked.map((agent) => agent.id)).toEqual(["y"]);
  });
});

describe("NewWorkspaceScreen base ref picker", () => {
  beforeEach(() => {
    h.preferences.current = { isolation: "worktree" };
    h.checkoutStatus.current = {
      isGit: true,
      error: null,
      currentBranch: "main",
      upstreamRef: "refs/remotes/origin/main",
    };
  });

  it("labels the trigger with the default base and lists branches and pull requests", async () => {
    local.getBranchSuggestions.mockResolvedValue({
      branchDetails: [{ name: "feature", committerDate: 10, hasLocal: true, localAhead: 0 }],
    });
    h.forgeSearch.current = {
      data: {
        authState: "authenticated",
        items: [
          {
            number: 12,
            title: "Fix login",
            headRefName: "fix-login",
            baseRefName: "main",
            updatedAt: "2026-01-02T00:00:00.000Z",
          },
        ],
      },
      isFetching: false,
    };
    const view = renderScreen();
    const trigger = view.getByTestId("new-workspace-ref-picker-trigger");
    expect(within(trigger).getByText("main")).toBeTruthy();
    expect((h.forgeSearchInput.current as { enabled: boolean }).enabled).toBe(false);

    fireEvent.click(trigger);
    const dialog = view.getByRole("dialog", { name: "Start from" });
    expect(
      await within(dialog).findByTestId("new-workspace-ref-picker-branch-feature"),
    ).toBeTruthy();
    expect(local.getBranchSuggestions).toHaveBeenCalledWith({
      cwd: "/work/p1",
      query: undefined,
      limit: 20,
    });
    expect((h.forgeSearchInput.current as { enabled: boolean }).enabled).toBe(true);
    const pr = within(dialog).getByTestId("new-workspace-ref-picker-pr-12");
    expect(within(pr).getByText("#12 Fix login")).toBeTruthy();
    expect(within(pr).getByText("into main")).toBeTruthy();
    expect(
      within(dialog)
        .getByTestId("new-workspace-ref-picker-branch-main")
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("selecting a pull request attaches it to the draft and shows it on the trigger", async () => {
    const pr = { number: 12, title: "Fix login", headRefName: "fix-login" };
    h.forgeSearch.current = {
      data: { authState: "authenticated", items: [pr] },
      isFetching: false,
    };
    const view = renderScreen();
    fireEvent.click(view.getByTestId("new-workspace-ref-picker-trigger"));
    fireEvent.click(view.getByTestId("new-workspace-ref-picker-pr-12"));
    expect(h.setAttachments).toHaveBeenCalledWith([
      { kind: "github_pr", item: pr, owner: "new-workspace-picker" },
    ]);
    expect(view.queryByRole("dialog", { name: "Start from" })).toBeNull();
    expect(
      within(view.getByTestId("new-workspace-ref-picker-trigger")).getByText("#12 Fix login"),
    ).toBeTruthy();
  });

  it("hides pull requests when the forge search is not authenticated", () => {
    h.forgeSearch.current = {
      data: {
        authState: "unauthenticated",
        items: [{ number: 12, title: "Fix login", headRefName: "fix-login" }],
      },
      isFetching: false,
    };
    const view = renderScreen();
    fireEvent.click(view.getByTestId("new-workspace-ref-picker-trigger"));
    expect(view.queryByTestId("new-workspace-ref-picker-pr-12")).toBeNull();
  });

  it("debounces the search and reports progress while refs are loading", async () => {
    vi.useFakeTimers();
    h.checkoutStatus.current = null;
    h.forgeSearch.current = { data: undefined, isFetching: true };
    const view = renderScreen();
    fireEvent.click(view.getByTestId("new-workspace-ref-picker-trigger"));
    expect(view.getByText("Searching...")).toBeTruthy();
    fireEvent.change(view.getByLabelText("Start from search"), { target: { value: " feat " } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180); // virtual time
    });
    expect(local.getBranchSuggestions).toHaveBeenLastCalledWith({
      cwd: "/work/p1",
      query: "feat",
      limit: 20,
    });
    expect((h.forgeSearchInput.current as { query: string; kinds: string[] }).query).toBe("feat");

    h.forgeSearch.current = { data: undefined, isFetching: false };
    fireEvent.click(view.getByRole("button", { name: "Close Start from" }));
    fireEvent.click(view.getByTestId("new-workspace-ref-picker-trigger"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180); // virtual time
    });
    // Closing the picker drops the search, so reopening lists everything again.
    expect((h.forgeSearchInput.current as { query: string }).query).toBe("");
    expect(view.getByText("No matching refs.")).toBeTruthy();
  });

  it("selects a pull request the composer auto-attached only after it detected one", () => {
    const view = renderScreen();
    const pr = { number: 7, title: "Auto", headRefName: "auto" };
    act(() => composer().onForgeChangeRequestAutoAttach?.(pr));
    expect(
      within(view.getByTestId("new-workspace-ref-picker-trigger")).getByText("main"),
    ).toBeTruthy();
    act(() => composer().onForgeChangeRequestDetected?.());
    act(() => composer().onForgeChangeRequestAutoAttach?.(pr));
    expect(
      within(view.getByTestId("new-workspace-ref-picker-trigger")).getByText("#7 Auto"),
    ).toBeTruthy();
  });

  it("drops pull request attachments when the target project changes", () => {
    const prAttachment = {
      kind: "github_pr",
      item: { number: 12, title: "Fix login" },
      owner: "new-workspace-picker",
    } as unknown as UserComposerAttachment;
    const note = {
      kind: "file",
      attachment: { type: "text" },
    } as unknown as UserComposerAttachment;
    h.attachments.current = [prAttachment, note];
    const view = renderScreen();
    fireEvent.click(view.getByTestId("new-workspace-project-picker-trigger"));
    fireEvent.click(view.getByTestId("new-workspace-project-picker-option-view-p2"));
    expect(h.setAttachments).toHaveBeenCalledWith([note]);
  });
});

describe("NewWorkspaceScreen empty workspace", () => {
  it("creates a local workspace in the project directory and opens it", async () => {
    renderScreen();
    await submit();
    expect(local.createWorkspace).toHaveBeenCalledTimes(1);
    const request = local.createWorkspace.mock.calls[0][0];
    expect(request.source).toEqual({ kind: "directory", path: "/work/p1", projectId: "p1" });
    expect(request.agent).toBeUndefined();
    expect(request.firstAgentContext).toBeUndefined();
    expect(typeof request.idempotencyKey).toBe("string");
    expect(h.updatePreferences).toHaveBeenCalledWith({ launchTarget: { kind: "chat" } });
    expect(
      (h.composerState.current as { persistFormPreferences: ReturnType<typeof vi.fn> })
        .persistFormPreferences,
    ).toHaveBeenCalled();
    const [serverId, merged] = h.runtimeStore.acceptWorkspaceSnapshots.mock.calls[0];
    expect(serverId).toBe("local");
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ id: "ws-1", status: "done" });
    expect(h.navigateToWorkspace).toHaveBeenCalledWith({ serverId: "local", workspaceId: "ws-1" });
    expect(h.setFullscreen).toHaveBeenCalledWith("chat", false);
    expect(h.setFullscreen).toHaveBeenCalledWith("terminal", false);
    // The screen is about to be replaced; it stays locked rather than accept a second submit.
    expect(composer().isSubmitLoading).toBe(true);
  });

  it("asks for a read-only directory workspace when the host advertises it", async () => {
    h.features = new Map([["local", new Set(["workspaceMultiplicity", "workspaceReadOnly"])]]);
    h.preferences.current = { isolation: "readonly" };
    renderScreen();
    await submit();
    expect(local.createWorkspace.mock.calls[0][0].source).toEqual({
      kind: "directory",
      path: "/work/p1",
      projectId: "p1",
      sandbox: "read_only",
    });
    expect(h.ensureCheckoutStatus).not.toHaveBeenCalled();
  });

  it("creates a plain local workspace for a remembered read-only choice on older hosts", async () => {
    h.features = new Map([["local", new Set(["workspaceMultiplicity"])]]);
    h.preferences.current = { isolation: "readonly" };
    renderScreen();
    await submit();
    expect(local.createWorkspace.mock.calls[0][0].source).toEqual({
      kind: "directory",
      path: "/work/p1",
      projectId: "p1",
    });
  });

  it("creates a worktree from the default base ref with a generated slug", async () => {
    h.preferences.current = { isolation: "sandboxed-worktree" };
    h.ensureCheckoutStatus.mockResolvedValue({
      currentBranch: "main",
      upstreamRef: "refs/remotes/origin/main",
    });
    renderScreen();
    await submit();
    expect(h.ensureCheckoutStatus).toHaveBeenCalledWith(
      expect.objectContaining({ client: local, serverId: "local", cwd: "/work/p1" }),
    );
    const request = local.createWorkspace.mock.calls[0][0];
    expect(request.source).toMatchObject({
      kind: "worktree",
      cwd: "/work/p1",
      projectId: "p1",
      action: "branch-off",
      refName: "refs/remotes/origin/main",
      sandbox: "worktree_writes",
    });
    expect(request.source.worktreeSlug).toEqual(expect.any(String));
    expect(request.source.worktreeSlug.length).toBeGreaterThan(0);
  });

  it("releases the lock without navigating when the user already left the screen", async () => {
    renderScreen();
    h.pathname.current = "/h/local/workspace/other";
    cleanup();
    h.pathname.current = "/h/local/workspace/other";
    renderScreen();
    await submit();
    expect(local.createWorkspace).toHaveBeenCalledTimes(1);
    expect(h.navigateToWorkspace).not.toHaveBeenCalled();
    expect(composer().isSubmitLoading).toBe(false);
  });

  it("shows the daemon's error and unlocks for a retry", async () => {
    local.createWorkspace.mockResolvedValue({ error: "branch already exists" });
    const view = renderScreen();
    await submit();
    expect(view.getByRole("alert").textContent).toBe("branch already exists");
    expect(composer().isSubmitLoading).toBe(false);
    expect(h.navigateToWorkspace).not.toHaveBeenCalled();

    // The message describes the last submitted target; choosing another target clears it.
    fireEvent.click(view.getByTestId("new-workspace-project-picker-trigger"));
    fireEvent.click(view.getByTestId("new-workspace-project-picker-option-view-p2"));
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("falls back to a generic message when the daemon returns neither workspace nor error", async () => {
    local.createWorkspace.mockResolvedValue({});
    const view = renderScreen();
    await submit();
    expect(view.getByRole("alert").textContent).toBe("Failed to create worktree");
  });

  it("refuses to submit while the host is disconnected", async () => {
    local.isConnected = false;
    const view = renderScreen();
    await submit();
    expect(view.getByRole("alert").textContent).toBe("Host is not connected");
    expect(local.createWorkspace).not.toHaveBeenCalled();
  });

  it("asks for a project when none is selected", async () => {
    h.projects = [];
    const view = renderScreen();
    await submit({ cwd: "" });
    expect(view.getByRole("alert").textContent).toBe("Choose a project");
  });

  it("keeps the error when the same isolation is chosen again and clears it for a new one", async () => {
    local.createWorkspace.mockResolvedValue({ error: "nope" });
    const view = renderScreen();
    await submit();
    fireEvent.click(view.getByTestId("workspace-create-isolation-trigger"));
    fireEvent.click(view.getByTestId("workspace-create-isolation-local"));
    expect(view.getByRole("alert").textContent).toBe("nope");
    fireEvent.click(view.getByTestId("workspace-create-isolation-trigger"));
    fireEvent.click(view.getByTestId("workspace-create-isolation-worktree"));
    expect(view.queryByRole("alert")).toBeNull();
  });
});

describe("NewWorkspaceScreen chat submission", () => {
  it("creates the workspace with its first agent and hands the draft to the workspace", async () => {
    local.createWorkspace.mockImplementation(
      async (request: { onEvent?: (s: unknown) => void }) => {
        request.onEvent?.({ workspace: null });
        request.onEvent?.({ workspace: workspacePayload() });
        // A later snapshot must not navigate a second time.
        request.onEvent?.({ workspace: workspacePayload() });
        return { workspace: workspacePayload(), agent: agentPayload() };
      },
    );
    renderScreen();
    await submit({ text: "  Build the feature  " });

    const request = local.createWorkspace.mock.calls[0][0];
    expect(request.agent).toMatchObject({
      config: {
        provider: "codex",
        cwd: "/work/p1",
        modeId: "auto",
        model: "gpt-5",
        thinkingOptionId: "high",
        featureValues: { web: true },
      },
      initialPrompt: "  Build the feature  ",
      clientMessageId: "draft-1:initial-message",
    });
    expect(request.agent.modelPreset).toBeUndefined();
    expect(request.firstAgentContext).toEqual({ prompt: "Build the feature", attachments: [] });

    // The snapshot event shows the workspace as running before the response arrives.
    expect(h.runtimeStore.acceptWorkspaceSnapshots.mock.calls[0][1][0]).toMatchObject({
      id: "ws-1",
      status: "running",
    });
    expect(useCreateFlowStore.getState().pendingByDraftId["draft-1"]).toMatchObject({
      serverId: "local",
      workspaceId: "ws-1",
      text: "Build the feature",
      clientMessageId: "draft-1:initial-message",
      lifecycle: "active",
    });
    const pending = useWorkspaceDraftSubmissionStore.getState().pendingByDraftId["draft-1"];
    expect(pending).toMatchObject({
      serverId: "local",
      workspaceId: "ws-1",
      cwd: "/worktrees/ws-1",
      provider: "codex",
      modeId: "auto",
      model: "gpt-5",
      thinkingOptionId: "high",
      featureValues: { web: true },
    });
    await expect(pending.agentCreation?.result).resolves.toMatchObject({ id: "agent-1" });
    expect(h.clearDraft).toHaveBeenCalledWith("sent");
    expect(h.navigateToWorkspace).toHaveBeenCalledTimes(1);
    expect(h.navigateToWorkspace).toHaveBeenCalledWith({
      serverId: "local",
      workspaceId: "ws-1",
      target: { kind: "draft", draftId: "draft-1" },
    });
    // The response merges the workspace as running because the agent starts a turn.
    expect(h.runtimeStore.acceptWorkspaceSnapshots.mock.calls.at(-1)?.[1][0]).toMatchObject({
      id: "ws-1",
      status: "running",
    });
  });

  it("carries a forked draft's setup into the created workspace's directory", async () => {
    useWorkspaceDraftSubmissionStore.getState().setDraftSetup({
      draftId: "draft-1",
      setup: {
        provider: "claude",
        cwd: "/work/p1/packages/app",
        modeId: null,
        model: null,
        thinkingOptionId: null,
        featureValues: {},
      },
      sourceDirectory: "/work/p1",
    });
    h.composerState.current = composerState({ modelPreset: { id: "fast" } });
    local.createWorkspace.mockImplementation(
      async (request: { onEvent?: (s: unknown) => void }) => {
        request.onEvent?.({ workspace: workspacePayload() });
        return { workspace: workspacePayload(), agent: agentPayload() };
      },
    );
    renderScreen();
    await submit({ text: "go" });
    expect(local.createWorkspace.mock.calls[0][0].agent.modelPreset).toEqual({ id: "fast" });
    expect(h.navigateToWorkspace).toHaveBeenCalledWith({
      serverId: "local",
      workspaceId: "ws-1",
      target: {
        kind: "draft",
        draftId: "draft-1",
        setup: {
          provider: "codex",
          cwd: "/worktrees/ws-1/packages/app",
          modeId: "auto",
          model: "gpt-5",
          thinkingOptionId: "high",
          featureValues: { web: true },
        },
      },
    });
    expect(useWorkspaceDraftSubmissionStore.getState().pendingByDraftId["draft-1"].cwd).toBe(
      "/worktrees/ws-1/packages/app",
    );
  });

  it("consumes the draft in the background when creation finishes without a snapshot event", async () => {
    renderScreen();
    await submit({ text: "go" });
    expect(h.navigateToWorkspace).not.toHaveBeenCalled();
    expect(h.clearDraft).toHaveBeenCalledWith("sent");
    expect(composer().isSubmitLoading).toBe(false);
  });

  it("does not navigate when the snapshot arrives after the user left", async () => {
    h.pathname.current = "/sessions";
    local.createWorkspace.mockImplementation(
      async (request: { onEvent?: (s: unknown) => void }) => {
        request.onEvent?.({ workspace: workspacePayload() });
        return { workspace: workspacePayload(), agent: agentPayload() };
      },
    );
    renderScreen();
    await submit({ text: "go" });
    expect(h.navigateToWorkspace).not.toHaveBeenCalled();
    expect(useCreateFlowStore.getState().pendingByDraftId["draft-1"]).toBeUndefined();
    expect(composer().isSubmitLoading).toBe(false);
  });

  it("encodes image attachments and sends them with the first message", async () => {
    const image = {
      kind: "image",
      metadata: { id: "img-1", mimeType: "image/png" },
    } as unknown as UserComposerAttachment;
    h.encodeImages.mockResolvedValue([{ data: "AAAA", mimeType: "image/png" }]);
    renderScreen();
    await submit({ text: "look", attachments: [image] });
    expect(h.encodeImages).toHaveBeenCalledWith(
      [{ id: "img-1", mimeType: "image/png" }],
      expect.objectContaining({ text: "look", clientMessageId: "draft-1:initial-message" }),
    );
    expect(local.createWorkspace.mock.calls[0][0].agent.images).toEqual([
      { data: "AAAA", mimeType: "image/png" },
    ]);
  });

  it("requires a model before creating anything", async () => {
    h.composerState.current = composerState({ selectedProvider: null });
    const view = renderScreen();
    await submit({ text: "go" });
    expect(view.getByRole("alert").textContent).toBe("Select a model");
    expect(local.createWorkspace).not.toHaveBeenCalled();
    expect(composer().isSubmitLoading).toBe(false);
  });

  it("reports a missing composer state instead of submitting", async () => {
    h.composerState.current = null;
    const view = renderScreen();
    await submit({ text: "go" });
    expect(view.getByRole("alert").textContent).toBe("Composer state is required");
    expect(composer().agentControls).toBeUndefined();
  });

  it("fails when the daemon creates the workspace without the requested agent", async () => {
    local.createWorkspace.mockResolvedValue({ workspace: workspacePayload() });
    const view = renderScreen();
    await submit({ text: "go" });
    expect(view.getByRole("alert").textContent).toBe("Workspace creation returned no agent");
  });

  it("creates the workspace first and then the agent for a shared project", async () => {
    const shared = fakeClient();
    h.hosts = [host("shared:grant", "Shared")];
    h.projects = [project("p1", "Alpha", "shared:grant")];
    h.features = new Map([["shared:grant", new Set(["workspaceMultiplicity"])]]);
    h.clients = new Map([["shared:grant", shared]]);
    renderScreen({ serverId: "shared:grant" });
    await submit({ text: "go" });
    expect(shared.createWorkspace.mock.calls[0][0].agent).toBeUndefined();
    expect(shared.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        idempotencyKey: "draft-1:initial-message",
        initialPrompt: "go",
        config: expect.objectContaining({ provider: "codex", cwd: "/worktrees/ws-1" }),
      }),
    );
  });

  it("does not start a second handoff while one is already active for the draft", async () => {
    local.createWorkspace.mockImplementation(
      async (request: { onEvent?: (s: unknown) => void }) => {
        useCreateFlowStore.getState().setPending({
          serverId: "local",
          draftId: "draft-1",
          workspaceId: "ws-earlier",
          agentId: null,
          clientMessageId: "draft-1:initial-message",
          text: "earlier",
          timestamp: 1,
        });
        request.onEvent?.({ workspace: workspacePayload() });
        return { workspace: workspacePayload(), agent: agentPayload() };
      },
    );
    renderScreen();
    await submit({ text: "go" });
    expect(h.navigateToWorkspace).not.toHaveBeenCalled();
    expect(useCreateFlowStore.getState().pendingByDraftId["draft-1"].workspaceId).toBe(
      "ws-earlier",
    );
  });
});

describe("NewWorkspaceScreen terminal launch", () => {
  beforeEach(() => {
    h.terminalProfiles.current = profiles;
  });

  it("switches the composer to the remembered terminal profile and prompts for its argument", () => {
    h.preferences.current = { launchTarget: { kind: "terminal", profileId: "claude" } };
    renderScreen();
    expect(composer().inputMode).toBe("terminal");
    expect(composer().readOnly).toBe(false);
    expect(composer().placeholder).toBe("Prompt Claude");
    expect(composer().autoFocusKey).toBe("terminal:claude");
    expect(composer().attachments).toEqual([]);
    act(() => composer().onChangeText("fix it"));
    expect(composer().textSource.getSnapshot()).toBe("fix it");
  });

  it("falls back to chat when the remembered profile no longer exists", () => {
    h.preferences.current = { launchTarget: { kind: "terminal", profileId: "deleted" } };
    renderScreen();
    expect(composer().inputMode).toBeUndefined();
    expect((h.launch.current as { target: unknown }).target).toEqual({ kind: "chat" });
  });

  it("shows a profile without a prompt as a read-only command to launch", () => {
    renderScreen();
    act(() =>
      (h.launch.current as { onChange: (target: unknown) => void }).onChange({
        kind: "terminal",
        profileId: "htop",
      }),
    );
    expect(composer().readOnly).toBe(true);
    expect(composer().submitLabel).toBe("Launch");
    expect(composer().textSource.getSnapshot()).toBe("htop");
  });

  it("creates the workspace, starts the profile with the prompt and opens its terminal", async () => {
    h.preferences.current = { launchTarget: { kind: "terminal", profileId: "claude" } };
    renderScreen();
    act(() => composer().onChangeText("fix it"));
    await submit();
    expect(h.updatePreferences).toHaveBeenCalledWith({
      launchTarget: { kind: "terminal", profileId: "claude" },
    });
    expect(local.createWorkspace.mock.calls[0][0].firstAgentContext).toEqual({
      prompt: "fix it",
      attachments: [],
    });
    expect(local.createTerminal).toHaveBeenCalledWith("/worktrees/ws-1", "Claude", undefined, {
      command: "claude",
      args: ["fix it"],
      workspaceId: "ws-1",
    });
    expect(local.sendTerminalInput).not.toHaveBeenCalled();
    expect(
      queryClient.getQueryData<{ terminals: { id: string }[] }>(
        buildTerminalsQueryKey("local", "/worktrees/ws-1", "ws-1"),
      )?.terminals,
    ).toEqual([expect.objectContaining({ id: "term-1" })]);
    expect(h.navigateToWorkspace).toHaveBeenCalledWith({
      serverId: "local",
      workspaceId: "ws-1",
      target: { kind: "terminal", terminalId: "term-1" },
    });
    expect(composer().isSubmitLoading).toBe(true);
  });

  it("types the command into a blank terminal's shell", async () => {
    h.preferences.current = { launchTarget: { kind: "terminal", profileId: "blank" } };
    renderScreen();
    expect(composer().placeholder).toBe("Run a command, or leave empty for a blank terminal");
    act(() => composer().onChangeText(" npm run dev "));
    await submit();
    expect(local.createTerminal).toHaveBeenCalledWith("/worktrees/ws-1", undefined, undefined, {
      command: undefined,
      args: undefined,
      workspaceId: "ws-1",
    });
    expect(local.sendTerminalInput).toHaveBeenCalledWith("term-1", {
      type: "input",
      data: "npm run dev\r",
    });
  });

  it("reuses the created workspace when only the terminal failed", async () => {
    h.preferences.current = { launchTarget: { kind: "terminal", profileId: "claude" } };
    local.createTerminal.mockResolvedValueOnce({ terminal: null, error: "pty unavailable" });
    const view = renderScreen();
    await submit();
    expect(view.getByRole("alert").textContent).toBe("pty unavailable");
    expect(composer().isSubmitLoading).toBe(false);

    await submit();
    expect(local.createWorkspace).toHaveBeenCalledTimes(1);
    expect(local.createTerminal).toHaveBeenCalledTimes(2);
    expect(view.queryByRole("alert")).toBeNull();
    expect(h.navigateToWorkspace).toHaveBeenCalledTimes(1);
  });

  it("uses the generic failure message when the daemon gives no terminal and no reason", async () => {
    h.preferences.current = { launchTarget: { kind: "terminal", profileId: "claude" } };
    local.createTerminal.mockResolvedValue({ terminal: null });
    const view = renderScreen();
    await submit();
    expect(view.getByRole("alert").textContent).toBe("Failed to create worktree");
  });

  it("keeps the terminal running but stays put when the user left before it was ready", async () => {
    h.preferences.current = { launchTarget: { kind: "terminal", profileId: "claude" } };
    h.pathname.current = "/sessions";
    renderScreen();
    await submit();
    expect(local.createTerminal).toHaveBeenCalledTimes(1);
    expect(h.navigateToWorkspace).not.toHaveBeenCalled();
    expect(composer().isSubmitLoading).toBe(false);
  });
});

describe("NewWorkspaceScreen voice agent", () => {
  it("creates an empty agent, registers it and opens it for the microphone", async () => {
    renderScreen();
    let agentId: string | null = null;
    await act(async () => {
      agentId = (await composer().onCreateVoiceAgent?.()) ?? null;
    });
    expect(agentId).toBe("agent-1");
    const request = local.createWorkspace.mock.calls[0][0];
    expect(request.agent).toEqual({
      config: {
        provider: "codex",
        cwd: "/work/p1",
        modeId: "auto",
        model: "gpt-5",
        thinkingOptionId: "high",
        featureValues: { web: true },
      },
    });
    expect(h.runtimeStore.acceptAgentSnapshot).toHaveBeenCalledWith(
      "local",
      expect.objectContaining({ id: "agent-1", serverId: "local" }),
    );
    expect(h.clearDraft).toHaveBeenCalledWith("sent");
    expect(h.navigateToWorkspace).toHaveBeenCalledWith({
      serverId: "local",
      workspaceId: "ws-1",
      target: { kind: "agent", agentId: "agent-1" },
    });
    expect(composer().isSubmitLoading).toBe(false);
  });

  it("does not open the agent when the user left the screen during creation", async () => {
    h.pathname.current = "/sessions";
    renderScreen();
    let agentId: string | null = "unset";
    await act(async () => {
      agentId = (await composer().onCreateVoiceAgent?.()) ?? null;
    });
    expect(agentId).toBeNull();
    expect(h.navigateToWorkspace).not.toHaveBeenCalled();
    expect(h.runtimeStore.acceptAgentSnapshot).not.toHaveBeenCalled();
  });

  it("rejects without a selected model and ignores requests while another action is pending", async () => {
    h.composerState.current = composerState({ selectedProvider: null });
    renderScreen();
    await expect(composer().onCreateVoiceAgent?.()).rejects.toThrow("Select a model");

    cleanup();
    h.composerState.current = composerState();
    useCreateFlowStore.getState().setPending({
      serverId: "local",
      draftId: "draft-1",
      workspaceId: "ws-1",
      agentId: null,
      clientMessageId: "draft-1:initial-message",
      text: "hi",
      timestamp: 1,
    });
    renderScreen();
    await expect(composer().onCreateVoiceAgent?.()).resolves.toBeNull();
    expect(local.createWorkspace).not.toHaveBeenCalled();
  });
});

describe("NewWorkspaceScreen host selection", () => {
  beforeEach(() => {
    h.hosts = [host("local", "Local"), host("remote", "Remote")];
    h.clients.set("remote", fakeClient());
    h.features.set("remote", new Set(["workspaceMultiplicity"]));
    h.statuses = new Map([
      ["local", "online"],
      ["remote", "online"],
    ]);
    h.projects = [project("p1", "Alpha"), project("r1", "Remote project", "remote")];
  });

  it("switches the target host, its projects and the composer's working directory", () => {
    const view = renderScreen();
    fireEvent.click(view.getByTestId("host-picker-trigger"));
    fireEvent.click(view.getByTestId("new-workspace-host-picker-option-remote"));
    expect(view.queryByTestId("host-picker")).toBeNull();
    expect(within(view.getByTestId("host-picker-trigger")).getByText("Remote")).toBeTruthy();
    expect(
      within(view.getByTestId("new-workspace-project-picker-trigger")).getByText("Remote project"),
    ).toBeTruthy();
    expect(composer().serverId).toBe("remote");
    expect(composer().cwd).toBe("/work/r1");
    expect((h.launch.current as { serverId: string }).serverId).toBe("remote");
  });

  it("clears a stale error and pull request attachments when the host changes", async () => {
    const prAttachment = {
      kind: "github_pr",
      item: { number: 12, title: "Fix login" },
    } as unknown as UserComposerAttachment;
    h.attachments.current = [prAttachment];
    local.createWorkspace.mockResolvedValue({ error: "nope" });
    const view = renderScreen();
    await submit();
    expect(view.getByRole("alert")).toBeTruthy();
    fireEvent.click(view.getByTestId("host-picker-trigger"));
    fireEvent.click(view.getByTestId("new-workspace-host-picker-option-remote"));
    expect(view.queryByRole("alert")).toBeNull();
    expect(h.setAttachments).toHaveBeenCalledWith([]);
  });

  it("starts on the host of the last active workspace's project", () => {
    h.lastSelection.current = { serverId: "remote", workspaceId: "ws-last" };
    h.lastWorkspace.current = {
      id: "ws-last",
      projectId: "r1",
      projectDisplayName: "Remote project",
      projectRootPath: "/work/r1",
      projectKind: "git",
    };
    const view = renderScreen({ serverId: "" });
    expect(within(view.getByTestId("host-picker-trigger")).getByText("Remote")).toBeTruthy();
    expect(composer().serverId).toBe("remote");
  });
});

describe("NewWorkspaceScreen super workspace", () => {
  function superWorkspacePayload() {
    return {
      ...workspacePayload("ws-super", "/data/worktrees/holy-gorilla"),
      projectId: "super",
      projectKind: "non_git",
      workspaceKind: "directory",
      superWorkspace: { members: [] },
    };
  }

  function superProject(): HostProjectListItem {
    return {
      ...project("super", "Super Workspaces", "local", "unsupported"),
      projectKey: SUPER_WORKSPACE_PROJECT_KEY,
    };
  }

  beforeEach(() => {
    h.features = new Map([["local", new Set(["workspaceMultiplicity", "workspaceSuper"])]]);
    h.projects = [superProject(), project("p1", "Alpha"), project("p2", "Beta")];
  });

  const projectTrigger = (view: ReturnType<typeof renderScreen>) =>
    view.getByTestId("new-workspace-project-picker-trigger");
  const projectOption = (view: ReturnType<typeof renderScreen>, id: string) =>
    view.getByTestId(`new-workspace-project-picker-option-view-${id}`);

  it("is offered only by a host that supports it and has a Git project", () => {
    const offered = () => {
      const view = renderScreen();
      const trigger = view.queryByTestId("workspace-create-isolation-trigger");
      if (trigger) fireEvent.click(trigger);
      const option = view.queryByTestId("workspace-create-isolation-super-workspace");
      cleanup();
      return option?.textContent ?? null;
    };
    expect(offered()).toBe("Super workspace");
    h.projects = [superProject(), project("p1", "Plain", "local", "unsupported")];
    expect(offered()).toBeNull();
    h.projects = [project("p1", "Alpha")];
    h.features = new Map([["local", new Set(["workspaceMultiplicity"])]]);
    expect(offered()).toBeNull();
  });

  it("creates one workspace from the projects that were picked", async () => {
    local.createWorkspace.mockResolvedValue({
      workspace: superWorkspacePayload(),
      agent: agentPayload(),
    });
    const view = renderScreen();
    fireEvent.click(view.getByTestId("workspace-create-isolation-trigger"));
    fireEvent.click(view.getByTestId("workspace-create-isolation-super-workspace"));
    expect(h.updatePreferences).toHaveBeenCalledWith({ isolation: "super-workspace" });
    expect(view.queryByTestId("new-workspace-ref-picker-trigger")).toBeNull();

    fireEvent.click(projectTrigger(view));
    expect(view.queryByTestId("new-workspace-project-picker-option-view-super")).toBeNull();
    expect(projectOption(view, "p1").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(projectOption(view, "p2"));
    expect(projectOption(view, "p2").getAttribute("aria-selected")).toBe("true");
    expect(within(projectTrigger(view)).getByText("Alpha, Beta")).toBeTruthy();

    await submit({ text: "Ship it" });
    const request = local.createWorkspace.mock.calls[0][0];
    expect(request.source).toEqual({
      kind: "super_workspace",
      projectIds: ["p1", "p2"],
      worktreeSlug: expect.any(String),
    });
    expect(request.agent).toMatchObject({
      initialPrompt: "Ship it",
      config: { provider: "codex", cwd: "/work/p1" },
    });
    expect(h.ensureCheckoutStatus).not.toHaveBeenCalled();
  });

  it("keeps the composer on a member when the selected project is removed", () => {
    h.preferences.current = { isolation: "super-workspace" };
    const view = renderScreen();
    fireEvent.click(projectTrigger(view));
    fireEvent.click(projectOption(view, "p2"));
    expect(composer().cwd).toBe("/work/p1");
    fireEvent.click(projectOption(view, "p1"));
    expect(composer().cwd).toBe("/work/p2");
    expect(within(projectTrigger(view)).getByText("Beta")).toBeTruthy();
  });

  it("asks for a project instead of submitting an empty super workspace", async () => {
    h.preferences.current = { isolation: "super-workspace" };
    const view = renderScreen();
    fireEvent.click(projectTrigger(view));
    fireEvent.click(projectOption(view, "p1"));
    expect(view.getByRole("alert").textContent).toBe("Choose at least one project");
    fireEvent.click(view.getByRole("button", { name: "Close Projects" }));
    await submit();
    expect(local.createWorkspace).not.toHaveBeenCalled();
    fireEvent.click(projectOption(view, "p2"));
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("opens with the super type from the super project's row, whatever is remembered", async () => {
    h.preferences.current = { isolation: "local" };
    const view = renderScreen({
      projectId: "super",
      sourceDirectory: "/work/super",
      displayName: "Super Workspaces",
    });
    expect(
      within(view.getByTestId("workspace-create-isolation-trigger")).getByText("Super workspace"),
    ).toBeTruthy();
    expect(within(projectTrigger(view)).getByText("Alpha")).toBeTruthy();
    await submit();
    expect(local.createWorkspace.mock.calls[0][0].source).toMatchObject({
      kind: "super_workspace",
      projectIds: ["p1"],
    });
    expect(h.updatePreferences).not.toHaveBeenCalledWith({ isolation: "super-workspace" });
  });

  it("still adds a super workspace after the group left the project list", () => {
    h.preferences.current = { isolation: "local" };
    const route = {
      projectId: "super",
      sourceDirectory: "/work/super",
      displayName: "Super Workspaces",
    };
    const view = renderScreen(route);
    h.projects = [project("p1", "Alpha"), project("p2", "Beta")];
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <NewWorkspaceScreen serverId="local" draftId="draft-1" {...route} />
      </QueryClientProvider>,
    );
    expect(
      within(view.getByTestId("workspace-create-isolation-trigger")).getByText("Super workspace"),
    ).toBeTruthy();
    expect(within(projectTrigger(view)).getByText("Alpha")).toBeTruthy();
  });

  it("starts a forked Agent at the root of the super workspace", async () => {
    h.preferences.current = { isolation: "super-workspace" };
    useWorkspaceDraftSubmissionStore.getState().setDraftSetup({
      draftId: "draft-1",
      sourceDirectory: "/work/p1",
      setup: {
        provider: "codex",
        cwd: "/work/p1/src",
        modeId: null,
        model: null,
        thinkingOptionId: null,
        featureValues: {},
      },
    });
    local.createWorkspace.mockImplementation(
      async (request: { onEvent: (snapshot: unknown) => void }) => {
        request.onEvent({ workspace: superWorkspacePayload() });
        return { workspace: superWorkspacePayload(), agent: agentPayload() };
      },
    );
    renderScreen();
    await submit({ text: "Continue" });
    expect(h.navigateToWorkspace.mock.calls[0][0].target.setup.cwd).toBe(
      "/data/worktrees/holy-gorilla",
    );
  });
});
