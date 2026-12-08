/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { CommandCenter } from "./command-center";
import type { CommandCenterContribution } from "./contributions";
import { COMMAND_CENTER_LIST_METRICS } from "./list-metrics";
import { CommandCenterProvider, useCommandCenterActions } from "./provider";

interface ListProps {
  data: readonly { key: string }[];
  renderItem: (info: { item: unknown; index: number }) => React.ReactNode;
  keyExtractor: (item: unknown) => string;
  getItemLayout: (data: unknown, index: number) => { length: number; offset: number };
  ListEmptyComponent: React.ReactNode;
  testID: string;
  onLayout: (event: { nativeEvent: { layout: { height: number } } }) => void;
  onScroll: (event: { nativeEvent: { contentOffset: { y: number } } }) => void;
}

interface OverlayRegistration {
  active: boolean;
  layer: number;
  onKeyDown: (event: KeyboardEvent) => boolean;
}

interface FocusRetry {
  focus: () => void;
  isFocused: () => boolean;
  onTimeout: () => void;
}

const mocks = vi.hoisted(() => ({
  isNative: false,
  compact: false,
  hosts: [{ serverId: "host" }] as { serverId: string }[],
  agents: [] as unknown[],
  agentsDemand: [] as boolean[],
  projects: [] as unknown[],
  projectsEnabled: [] as boolean[],
  iconTargets: [] as unknown[],
  icons: new Map<string, string>(),
  fileSearch: {
    entries: [] as { path: string; name: string; directory: string }[],
    loading: false,
    error: null as string | null,
    openFile: vi.fn(),
  },
  fileSearchInputs: [] as { enabled: boolean; query: string }[],
  list: null as unknown,
  lists: [] as string[],
  scrollToOffset: vi.fn(),
  overlay: null as unknown,
  overlayLayerRequests: [] as boolean[],
  sheetVisibility: [] as { visible: boolean; isEnabled: boolean }[],
  navigateToWorkspace: vi.fn(),
  navigateToAgent: vi.fn(),
  dispatch: vi.fn(),
  clearFocusRestore: vi.fn(),
  takeFocusRestore: vi.fn(),
  focusRetries: [] as unknown[],
  cancelFocusRetry: vi.fn(),
}));

function createListMock(kind: string) {
  return async () => {
    const ReactModule = await import("react");
    return ReactModule.forwardRef(function ListMock(props: ListProps, ref: React.Ref<unknown>) {
      ReactModule.useImperativeHandle(ref, () => ({ scrollToOffset: mocks.scrollToOffset }));
      mocks.list = props;
      mocks.lists.push(kind);
      return (
        <div data-testid={props.testID} data-list={kind}>
          {props.data.length === 0
            ? props.ListEmptyComponent
            : props.data.map((item, index) => (
                <div key={props.keyExtractor(item)} data-row={props.keyExtractor(item)}>
                  {props.renderItem({ item, index })}
                </div>
              ))}
        </div>
      );
    });
  };
}

vi.mock("react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native")>()),
  FlatList: await createListMock("flat")(),
  Modal: ({
    visible,
    onRequestClose,
    children,
  }: React.PropsWithChildren<{ visible: boolean; onRequestClose: () => void }>) =>
    visible ? (
      <div role="dialog">
        <button data-testid="modal-request-close" onClick={onRequestClose} />
        {children}
      </div>
    ) : null,
}));
vi.mock("@gorhom/bottom-sheet", async () => ({
  BottomSheetFlatList: await createListMock("bottom-sheet")(),
}));
vi.mock("@/components/ui/isolated-bottom-sheet-modal", () => ({
  IsolatedBottomSheetModal: ({ children }: React.PropsWithChildren) => (
    <div data-testid="command-center-sheet">{children}</div>
  ),
  useIsolatedBottomSheetVisibility: (input: { visible: boolean; isEnabled: boolean }) => {
    mocks.sheetVisibility.push({ visible: input.visible, isEnabled: input.isEnabled });
    return { sheetRef: { current: null }, handleSheetChange: vi.fn(), handleSheetDismiss: vi.fn() };
  },
}));
vi.mock("@/constants/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/platform")>();
  return {
    ...actual,
    get isNative() {
      return mocks.isNative;
    },
    get isWeb() {
      return !mocks.isNative;
    },
  };
});
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => mocks.compact,
}));
vi.mock("@/components/agent-status-dot", () => ({
  AgentStatusDot: ({
    status,
    requiresAttention,
  }: {
    status: string;
    requiresAttention: boolean;
  }) => <i data-agent-status={status} data-attention={String(requiresAttention)} />,
}));
vi.mock("@/components/material-file-icon", () => ({
  MaterialFileIcon: ({ fileName }: { fileName: string }) => <i data-file-icon={fileName} />,
}));
vi.mock("@/components/project-icon-view", () => ({
  ProjectIconView: ({ iconDataUri, initial }: { iconDataUri: string | null; initial: string }) => (
    <i data-project-icon={iconDataUri ?? ""} data-initial={initial} />
  ),
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <i data-spinner />,
}));
vi.mock("@/components/ui/shortcut", () => ({
  Shortcut: ({ chord }: { chord: string[][] }) => (
    <kbd>{chord.map((combo) => combo.join("+")).join(" ")}</kbd>
  ),
}));
vi.mock("@/hooks/use-aggregated-agents", () => ({
  useAggregatedAgents: (options: { demand: boolean }) => {
    mocks.agentsDemand.push(options.demand);
    return { agents: mocks.agents };
  },
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: (options: { enabled: boolean }) => {
    mocks.projectsEnabled.push(options.enabled);
    return { projects: mocks.projects };
  },
}));
vi.mock("@/hooks/use-time-ago", () => ({
  useTimeAgo: (date: Date | null) => (date ? "5m ago" : null),
}));
vi.mock("@/projects/icons", () => ({
  useProjectIcons: (input: { projects: unknown[] }) => {
    mocks.iconTargets = input.projects;
    return mocks.icons;
  },
}));
vi.mock("@/lib/overlay-root", () => ({
  OverlayLayerProvider: ({ children }: React.PropsWithChildren) => <>{children}</>,
  useGlobalWebOverlayLayer: (_kind: string, active: boolean) => {
    mocks.overlayLayerRequests.push(active);
    return 7;
  },
  useWebOverlayRegistration: (registration: OverlayRegistration) => {
    mocks.overlay = registration;
    return () => undefined;
  },
}));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => mocks.hosts }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: mocks.navigateToWorkspace,
}));
vi.mock("@/navigation/navigate-to-agent", () => ({ navigateToAgent: mocks.navigateToAgent }));
vi.mock("@/keyboard/keyboard-action-dispatcher-context", () => ({
  useKeyboardActionDispatcher: () => ({ dispatch: mocks.dispatch }),
}));
vi.mock("@/utils/command-center-focus-restore", () => ({
  clearCommandCenterFocusRestoreElement: mocks.clearFocusRestore,
  takeCommandCenterFocusRestoreElement: mocks.takeFocusRestore,
}));
vi.mock("@/utils/web-focus", () => ({
  focusWithRetries: (options: FocusRetry) => {
    mocks.focusRetries.push(options);
    return mocks.cancelFocusRetry;
  },
}));
vi.mock("./workspace-file-search", () => ({
  useWorkspaceFileSearch: (input: { enabled: boolean; query: string }) => {
    mocks.fileSearchInputs.push(input);
    return mocks.fileSearch;
  },
}));

const ACTIVITY = new Date("2026-01-01T00:00:00Z");

function workspace(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: id,
    title: null,
    currentBranch: null,
    changeRequestNumber: null,
    statusEnteredAt: null,
    archivingAt: null,
    ...overrides,
  };
}

function project(workspaces: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    viewKey: "project-1",
    projectName: "ait",
    hosts: [
      {
        serverId: "host",
        serverName: "Workstation",
        projectId: "p1",
        repoRoot: "/repo",
        workspaces,
      },
    ],
    ...overrides,
  };
}

function agent(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    serverId: "host",
    serverLabel: "Workstation",
    title: `Agent ${id}`,
    cwd: "/repo/packages/app",
    workspaceId: null,
    status: "running",
    requiresAttention: false,
    lastActivityAt: null,
    ...overrides,
  };
}

function actionContribution(
  id: string,
  title: string,
  overrides: Partial<CommandCenterContribution> = {},
  presentation: Record<string, unknown> = {},
): CommandCenterContribution {
  return {
    id,
    group: "actions",
    groupRank: 0,
    rank: 0,
    keywords: [],
    visibility: "always",
    run: vi.fn(),
    ...overrides,
    presentation: { kind: "action", title, sectionTitle: "Actions", ...presentation },
  } as CommandCenterContribution;
}

function choiceContribution(
  id: string,
  path: [string, ...string[]],
  selected: boolean,
): CommandCenterContribution {
  return {
    id,
    group: "models",
    groupRank: 1,
    rank: 0,
    keywords: [],
    visibility: "query",
    run: vi.fn(),
    presentation: {
      kind: "choice",
      path,
      selected,
      testId: `choice-${id}`,
      icon: ({ size }: { size: number }) => <i data-choice-icon={size} />,
    },
  };
}

function Contributions({ actions }: { actions: readonly CommandCenterContribution[] }) {
  useCommandCenterActions({ sourceId: "test", enabled: true, actions });
  return null;
}

function renderCommandCenter(actions: readonly CommandCenterContribution[] = []) {
  return render(
    <CommandCenterProvider>
      <Contributions actions={actions} />
      <CommandCenter />
    </CommandCenterProvider>,
  );
}

function open(scope: "files" | null = null) {
  act(() => useKeyboardShortcutsStore.getState().setCommandCenterOpen(true, scope));
}

function isOpen(): boolean {
  return useKeyboardShortcutsStore.getState().commandCenterOpen;
}

function input(): HTMLInputElement {
  return screen.getByTestId("command-center-input") as HTMLInputElement;
}

function type(query: string) {
  fireEvent.change(input(), { target: { value: query } });
}

function overlay(): OverlayRegistration {
  return mocks.overlay as OverlayRegistration;
}

function list(): ListProps {
  return mocks.list as ListProps;
}

function pressKey(key: string): { handled: boolean; event: KeyboardEvent } {
  const event = new KeyboardEvent("keydown", { key, cancelable: true });
  let handled = false;
  act(() => {
    handled = overlay().onKeyDown(event);
  });
  return { handled, event };
}

function rowKeys(): string[] {
  return Array.from(document.querySelectorAll("[data-row]")).map(
    (row) => row.getAttribute("data-row") ?? "",
  );
}

function row(key: string): HTMLElement {
  const element = document.querySelector(`[data-row="${key}"]`);
  if (!(element instanceof HTMLElement)) throw new Error(`No row ${key}; have ${rowKeys()}`);
  return element;
}

function rowButton(key: string): HTMLElement {
  const button = row(key).querySelector('[role="button"]');
  if (!(button instanceof HTMLElement)) throw new Error(`Row ${key} is not pressable`);
  return button;
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.isNative = false;
  mocks.compact = false;
  mocks.hosts = [{ serverId: "host" }];
  mocks.agents = [];
  mocks.agentsDemand = [];
  mocks.projects = [];
  mocks.projectsEnabled = [];
  mocks.iconTargets = [];
  mocks.icons = new Map();
  mocks.fileSearch = { entries: [], loading: false, error: null, openFile: vi.fn() };
  mocks.fileSearchInputs = [];
  mocks.list = null;
  mocks.lists = [];
  mocks.overlay = null;
  mocks.overlayLayerRequests = [];
  mocks.sheetVisibility = [];
  mocks.focusRetries = [];
  mocks.takeFocusRestore.mockReturnValue(null);
  useKeyboardShortcutsStore.setState({ commandCenterOpen: false, commandCenterScope: null });
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useKeyboardShortcutsStore.setState({ commandCenterOpen: false, commandCenterScope: null });
});

describe("CommandCenter", () => {
  describe("closed", () => {
    it("renders nothing and asks for no agent or project data", () => {
      const view = renderCommandCenter([actionContribution("settings", "Settings")]);
      expect(view.container.textContent).toBe("");
      expect(screen.queryByTestId("command-center-panel")).toBeNull();
      expect(mocks.agentsDemand.every((demand) => demand === false)).toBe(true);
      expect(mocks.projectsEnabled.every((enabled) => enabled === false)).toBe(true);
      expect(overlay().active).toBe(false);
    });
  });

  describe("opening", () => {
    it("shows the search field, focuses it and registers as the top modal overlay", async () => {
      renderCommandCenter();
      open();
      expect(screen.getByTestId("command-center-panel")).toBeTruthy();
      expect(input().placeholder).toBe("Search commands, files, workspaces, and agents...");
      expect(overlay()).toMatchObject({ active: true, layer: 7 });
      expect(mocks.overlayLayerRequests.at(-1)).toBe(true);
      expect(mocks.agentsDemand.at(-1)).toBe(true);
      expect(mocks.projectsEnabled.at(-1)).toBe(true);
      await waitFor(() => expect(document.activeElement).toBe(input()));
    });

    it("says there are no matches when nothing is registered", () => {
      renderCommandCenter();
      open();
      expect(screen.getByTestId("command-center-results").textContent).toBe("No matches");
    });

    it("shows key hints and the number of selectable results in a footer", () => {
      renderCommandCenter([
        actionContribution("one", "One"),
        actionContribution("two", "Two", { rank: 1 }),
      ]);
      open();
      const footer = screen.getByTestId("command-center-footer");
      expect(footer.textContent).toContain("↑↓ to select");
      expect(footer.textContent).toContain("Enter to open");
      expect(screen.getByTestId("command-center-footer-count").textContent).toBe("2 results");
      type("one");
      expect(screen.getByTestId("command-center-footer-count").textContent).toBe("1 result");
    });

    it("hides the footer on the compact layout", () => {
      mocks.compact = true;
      renderCommandCenter([actionContribution("one", "One")]);
      open();
      expect(screen.queryByTestId("command-center-footer")).toBeNull();
    });

    it("does not search files until something is typed", () => {
      renderCommandCenter();
      open();
      expect(mocks.fileSearchInputs.at(-1)).toEqual({ enabled: false, query: "" });
      type("mess");
      expect(mocks.fileSearchInputs.at(-1)).toEqual({ enabled: true, query: "mess" });
      type("   ");
      expect(mocks.fileSearchInputs.at(-1)).toEqual({ enabled: false, query: "   " });
    });
  });

  describe("actions", () => {
    it("lists always-visible actions under their section, with subtitle, icon and shortcut", () => {
      renderCommandCenter([
        actionContribution(
          "settings",
          "Settings",
          {},
          {
            subtitle: "Preferences",
            shortcutKeys: [["mod", ","]],
            icon: ({ size }: { size: number }) => <i data-action-icon={size} />,
          },
        ),
        actionContribution("home", "Home", { visibility: "query" }),
      ]);
      open();
      expect(rowKeys()).toEqual(["section:actions", "test:settings"]);
      expect(row("section:actions").textContent).toBe("Actions");
      expect(row("test:settings").textContent).toBe("SettingsPreferencesmod+,");
      expect(row("test:settings").querySelector("[data-action-icon]")).not.toBeNull();
    });

    it("reveals query-only actions when the query matches them", () => {
      renderCommandCenter([
        actionContribution("settings", "Settings"),
        actionContribution("home", "Home", { visibility: "query" }),
      ]);
      open();
      type("home");
      expect(rowKeys()).toEqual(["section:actions", "test:home"]);
    });

    it("runs a clicked action and closes", () => {
      const settings = actionContribution("settings", "Settings");
      renderCommandCenter([settings]);
      open();
      fireEvent.click(rowButton("test:settings"));
      expect(settings.run).toHaveBeenCalledOnce();
      expect(isOpen()).toBe(false);
      expect(screen.queryByTestId("command-center-panel")).toBeNull();
    });

    it("shows a choice as a breadcrumb with its state, addressable by its test id", () => {
      renderCommandCenter([
        choiceContribution("opus", ["Model", "Claude", "Opus"], true),
        choiceContribution("sonnet", ["Model", "Claude", "Sonnet"], false),
      ]);
      open();
      type("model");
      const opus = screen.getByTestId("choice-opus");
      expect(opus.getAttribute("aria-label")).toBe("Model › Claude › Opus");
      expect(opus.getAttribute("aria-pressed")).toBe("true");
      expect(opus.textContent).toBe("ModelClaudeOpus");
      expect(opus.querySelector("[data-choice-icon]")).not.toBeNull();
      expect(screen.getByTestId("choice-sonnet").getAttribute("aria-pressed")).toBe("false");
    });
  });

  describe("workspaces and agents", () => {
    it("lists workspaces with project, branch and last activity, skipping ones being archived", () => {
      mocks.projects = [
        project([
          workspace("ws-1", {
            title: "Search rewrite",
            currentBranch: "feature/search",
            statusEnteredAt: ACTIVITY,
          }),
          workspace("ws-2", { name: "scratch" }),
          workspace("ws-3", { archivingAt: "2026-01-02T00:00:00Z" }),
        ]),
      ];
      mocks.icons = new Map([["project-1", "data:image/png;base64,AAAA"]]);
      renderCommandCenter();
      open();
      expect(rowKeys()).toEqual([
        "section:workspaces",
        "workspace:host:ws-1",
        "workspace:host:ws-2",
      ]);
      expect(row("section:workspaces").textContent).toBe("Workspaces");

      const first = screen.getByTestId("command-center-workspace-host:ws-1");
      expect(first.textContent).toContain("Search rewrite");
      expect(screen.getAllByTestId("command-center-workspace-subtitle")[0].textContent).toBe(
        "ait · feature/search",
      );
      expect(
        first.querySelector("[data-testid='command-center-result-timestamp']")?.textContent,
      ).toBe(" · 5m ago");
      expect(first.querySelector("[data-project-icon]")?.getAttribute("data-project-icon")).toBe(
        "data:image/png;base64,AAAA",
      );

      const second = screen.getByTestId("command-center-workspace-host:ws-2");
      expect(second.textContent).toContain("scratch");
      expect(second.querySelector("[data-testid='command-center-result-timestamp']")).toBeNull();
      expect(mocks.iconTargets).toEqual([
        expect.objectContaining({ projectViewKey: "project-1", iconWorkingDir: "/repo" }),
      ]);
    });

    it("names the host on each row only when more than one host is connected", () => {
      mocks.hosts = [{ serverId: "host" }, { serverId: "other" }];
      mocks.projects = [project([workspace("ws-1", { currentBranch: "main" })])];
      mocks.agents = [agent("a1")];
      renderCommandCenter();
      open();
      expect(screen.getByTestId("command-center-workspace-subtitle").textContent).toBe(
        "Workstation · ait · main",
      );
      expect(screen.getByTestId("command-center-agent-subtitle").textContent).toContain(
        "Workstation · ",
      );
    });

    it("opens a clicked workspace without restoring the previous focus", () => {
      mocks.projects = [project([workspace("ws-1")])];
      renderCommandCenter();
      open();
      fireEvent.click(rowButton("workspace:host:ws-1"));
      expect(mocks.navigateToWorkspace).toHaveBeenCalledExactlyOnceWith({
        serverId: "host",
        workspaceId: "ws-1",
      });
      expect(mocks.clearFocusRestore).toHaveBeenCalledOnce();
      expect(isOpen()).toBe(false);
    });

    it("lists agents with their status, workspace and last activity", () => {
      mocks.projects = [project([workspace("ws-1", { title: "Search rewrite" })])];
      mocks.agents = [
        agent("a1", {
          workspaceId: "ws-1",
          status: "idle",
          requiresAttention: true,
          lastActivityAt: ACTIVITY,
        }),
        agent("a2", { title: "" }),
      ];
      renderCommandCenter();
      open();
      expect(row("section:agents").textContent).toBe("Agents");

      const first = screen.getByTestId("command-center-agent-host:a1");
      expect(first.textContent).toBe("Agent a1Search rewrite · 5m ago");
      const dot = first.querySelector("[data-agent-status]");
      expect(dot?.getAttribute("data-agent-status")).toBe("idle");
      expect(dot?.getAttribute("data-attention")).toBe("true");

      // An untitled agent outside any workspace falls back to a name and its directory.
      const second = screen.getByTestId("command-center-agent-host:a2");
      expect(second.textContent).toContain("New agent");
      expect(second.textContent).toContain("app");
    });

    it("opens a clicked agent", () => {
      mocks.agents = [agent("a1")];
      renderCommandCenter();
      open();
      fireEvent.click(rowButton("agent:host:a1"));
      expect(mocks.navigateToAgent).toHaveBeenCalledExactlyOnceWith({
        serverId: "host",
        agentId: "a1",
      });
      expect(mocks.clearFocusRestore).toHaveBeenCalledOnce();
      expect(isOpen()).toBe(false);
    });

    it("filters workspaces and agents by the query and marks what matched", () => {
      mocks.projects = [
        project([
          workspace("ws-1", { title: "Search rewrite" }),
          workspace("ws-2", { title: "Billing" }),
        ]),
      ];
      mocks.agents = [agent("a1", { title: "Fix billing totals" }), agent("a2", { title: "Docs" })];
      renderCommandCenter();
      open();
      type("billing");
      expect(rowKeys().filter((key) => !key.startsWith("section:"))).toEqual([
        "workspace:host:ws-2",
        "agent:host:a1",
      ]);
      const marked = Array.from(row("workspace:host:ws-2").querySelectorAll("*")).filter(
        (node) => node.children.length === 0 && node.textContent === "Billing",
      );
      expect(marked.length).toBeGreaterThan(0);
    });

    it("finds an agent by a directory the row does not show", () => {
      mocks.agents = [agent("a1", { title: "Docs", cwd: "/srv/hidden-monorepo/packages/app" })];
      renderCommandCenter();
      open();
      type("hidden-monorepo");
      expect(rowKeys()).toContain("agent:host:a1");
    });
  });

  describe("files", () => {
    const FILES = [
      { path: "src/components/message.tsx", name: "message.tsx", directory: "src/components" },
      { path: "package.json", name: "package.json", directory: "" },
    ];

    it("lists daemon file matches with icon, name and directory", () => {
      mocks.fileSearch.entries = FILES;
      renderCommandCenter();
      open();
      type("mess");
      expect(rowKeys()).toEqual([
        "section:files",
        "file:src/components/message.tsx",
        "file:package.json",
      ]);
      const first = screen.getByTestId("command-center-file-row-src/components/message.tsx");
      expect(first.getAttribute("aria-label")).toBe("message.tsx src/components");
      expect(first.querySelector("[data-file-icon]")?.getAttribute("data-file-icon")).toBe(
        "message.tsx",
      );
      expect(first.querySelector("[data-testid='command-center-file-path']")?.textContent).toBe(
        " src/components",
      );
      const rootFile = screen.getByTestId("command-center-file-row-package.json");
      expect(rootFile.getAttribute("aria-label")).toBe("package.json");
      expect(rootFile.querySelector("[data-testid='command-center-file-path']")).toBeNull();
    });

    it("opens a clicked file and closes", () => {
      mocks.fileSearch.entries = FILES;
      renderCommandCenter();
      open();
      type("mess");
      fireEvent.click(screen.getByTestId("command-center-file-row-src/components/message.tsx"));
      expect(mocks.fileSearch.openFile).toHaveBeenCalledExactlyOnceWith(
        "src/components/message.tsx",
      );
      expect(isOpen()).toBe(false);
    });

    it("shows a spinner instead of 'no matches' while files are still being searched", () => {
      mocks.fileSearch.loading = true;
      renderCommandCenter();
      open();
      type("mess");
      const loading = screen.getByTestId("command-center-file-search-loading");
      expect(loading.getAttribute("aria-label")).toBe("Searching files...");
      expect(screen.getByTestId("command-center-results").textContent).toBe("");
    });

    it("shows the file search error instead of 'no matches'", () => {
      mocks.fileSearch.error = "Directory is not readable";
      renderCommandCenter();
      open();
      type("mess");
      expect(screen.getByTestId("command-center-file-search-error").textContent).toBe(
        "Error: Directory is not readable",
      );
      expect(screen.getByTestId("command-center-results").textContent).toBe("");
      expect(screen.queryByTestId("command-center-file-search-loading")).toBeNull();
    });

    describe("file scope", () => {
      it("searches files from the first keystroke and hides everything else", () => {
        mocks.fileSearch.entries = FILES;
        mocks.projects = [project([workspace("ws-1")])];
        renderCommandCenter([actionContribution("settings", "Settings")]);
        open("files");
        expect(input().placeholder).toBe("Search files...");
        expect(screen.getByTestId("command-center-files-scope").textContent).toBe("Files");
        expect(mocks.fileSearchInputs.at(-1)).toEqual({ enabled: true, query: "" });
        expect(rowKeys()).toEqual([
          "section:files",
          "file:src/components/message.tsx",
          "file:package.json",
        ]);
      });

      it("drops the scope when its chip is pressed", () => {
        mocks.projects = [project([workspace("ws-1")])];
        renderCommandCenter();
        open("files");
        fireEvent.click(screen.getByTestId("command-center-files-scope"));
        expect(screen.queryByTestId("command-center-files-scope")).toBeNull();
        expect(useKeyboardShortcutsStore.getState().commandCenterScope).toBeNull();
        expect(rowKeys()).toContain("workspace:host:ws-1");
        expect(isOpen()).toBe(true);
      });

      it("drops the scope on Backspace in an empty field, but not while there is a query", () => {
        renderCommandCenter();
        open("files");
        type("mess");
        expect(pressKey("Backspace").handled).toBe(false);
        expect(screen.getByTestId("command-center-files-scope")).toBeTruthy();

        type("");
        const { handled, event } = pressKey("Backspace");
        expect(handled).toBe(true);
        expect(event.defaultPrevented).toBe(true);
        expect(screen.queryByTestId("command-center-files-scope")).toBeNull();
      });
    });
  });

  describe("keyboard", () => {
    function threeActions() {
      const actions = [
        actionContribution("one", "One", { rank: 0 }),
        actionContribution("two", "Two", { rank: 1 }),
        actionContribution("three", "Three", { rank: 2 }),
      ];
      renderCommandCenter(actions);
      open();
      return actions;
    }

    it("runs the first result on Enter", () => {
      const [one] = threeActions();
      const { handled, event } = pressKey("Enter");
      expect(handled).toBe(true);
      expect(event.defaultPrevented).toBe(true);
      expect(one.run).toHaveBeenCalledOnce();
      expect(isOpen()).toBe(false);
    });

    it("moves the selection down and up, wrapping at either end", () => {
      const [one, two, three] = threeActions();
      pressKey("ArrowDown");
      pressKey("Enter");
      expect(two.run).toHaveBeenCalledOnce();

      open();
      pressKey("ArrowUp");
      pressKey("Enter");
      expect(three.run).toHaveBeenCalledOnce();

      open();
      pressKey("ArrowDown");
      pressKey("ArrowDown");
      pressKey("ArrowDown");
      pressKey("Enter");
      expect(one.run).toHaveBeenCalledOnce();
    });

    it("starts over from the top match when the query changes", () => {
      const [one, two] = threeActions();
      pressKey("ArrowDown");
      type("o");
      pressKey("Enter");
      expect(one.run).toHaveBeenCalledOnce();
      expect(two.run).not.toHaveBeenCalled();
    });

    it("closes on Escape", () => {
      threeActions();
      expect(pressKey("Escape").handled).toBe(true);
      expect(isOpen()).toBe(false);
    });

    it("leaves keys it has no use for to the text field", () => {
      threeActions();
      const { handled, event } = pressKey("a");
      expect(handled).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    });

    it("has nothing to run or move through when the list is empty", () => {
      renderCommandCenter();
      open();
      expect(pressKey("Enter").handled).toBe(false);
      expect(pressKey("ArrowDown").handled).toBe(false);
      expect(isOpen()).toBe(true);
    });

    it("ignores keys once it is closed", () => {
      threeActions();
      pressKey("Escape");
      expect(pressKey("Enter").handled).toBe(false);
    });
  });

  describe("keeping the selection in view", () => {
    function manyActions() {
      const actions = Array.from({ length: 8 }, (_unused, index) =>
        actionContribution(`a${index}`, `Action ${index}`, { rank: index }),
      );
      renderCommandCenter(actions);
      open();
      return actions;
    }
    const { singleLineRow, sectionTitle } = COMMAND_CENTER_LIST_METRICS.desktop;

    it("gives the list each row's exact position", () => {
      manyActions();
      expect(list().getItemLayout(null, 0)).toEqual({ index: 0, length: sectionTitle, offset: 0 });
      expect(list().getItemLayout(null, 2)).toEqual({
        index: 2,
        length: singleLineRow,
        offset: sectionTitle + singleLineRow,
      });
    });

    it("scrolls down just far enough to show a selection below the visible rows", () => {
      manyActions();
      const visibleLength = sectionTitle + singleLineRow * 2;
      act(() => list().onLayout({ nativeEvent: { layout: { height: visibleLength } } }));
      expect(mocks.scrollToOffset).not.toHaveBeenCalled();

      pressKey("ArrowDown");
      expect(mocks.scrollToOffset).not.toHaveBeenCalled();
      pressKey("ArrowDown");
      expect(mocks.scrollToOffset).toHaveBeenCalledExactlyOnceWith({
        offset: singleLineRow,
        animated: false,
      });
    });

    it("scrolls back up to a selection above the visible rows", () => {
      manyActions();
      act(() => list().onLayout({ nativeEvent: { layout: { height: singleLineRow * 2 } } }));
      act(() => list().onScroll({ nativeEvent: { contentOffset: { y: singleLineRow * 5 } } }));
      pressKey("ArrowDown");
      expect(mocks.scrollToOffset).toHaveBeenLastCalledWith({
        offset: sectionTitle + singleLineRow,
        animated: false,
      });
    });

    it("does not scroll before the list has been measured", () => {
      manyActions();
      for (let step = 0; step < 6; step += 1) pressKey("ArrowDown");
      expect(mocks.scrollToOffset).not.toHaveBeenCalled();
    });
  });

  describe("closing", () => {
    it("closes when the backdrop is pressed or the platform asks the dialog to close", () => {
      renderCommandCenter([actionContribution("settings", "Settings")]);
      open();
      const backdrop = screen.getByTestId("command-center-panel").previousElementSibling;
      if (!(backdrop instanceof HTMLElement)) throw new Error("No backdrop");
      fireEvent.click(backdrop);
      expect(isOpen()).toBe(false);

      open();
      fireEvent.click(screen.getByTestId("modal-request-close"));
      expect(isOpen()).toBe(false);
    });

    it("forgets the query, so the next opening starts clean", () => {
      renderCommandCenter([actionContribution("settings", "Settings")]);
      open();
      type("zzz");
      expect(rowKeys()).toEqual([]);
      pressKey("Escape");

      open();
      expect(input().value).toBe("");
      expect(rowKeys()).toContain("test:settings");
    });

    it("returns focus to where it was, falling back to the message input", () => {
      const previous = document.createElement("button");
      document.body.append(previous);
      mocks.takeFocusRestore.mockReturnValue(previous);
      renderCommandCenter();
      open();
      pressKey("Escape");

      expect(mocks.focusRetries).toHaveLength(1);
      const retry = mocks.focusRetries[0] as FocusRetry;
      expect(retry.isFocused()).toBe(false);
      retry.focus();
      expect(document.activeElement).toBe(previous);
      expect(retry.isFocused()).toBe(true);

      retry.onTimeout();
      expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith({
        id: "message-input.focus",
        scope: "message-input",
      });
      previous.remove();
    });

    it("stops trying to restore focus when it is opened again", () => {
      const previous = document.createElement("button");
      mocks.takeFocusRestore.mockReturnValue(previous);
      renderCommandCenter();
      open();
      pressKey("Escape");
      expect(mocks.cancelFocusRetry).not.toHaveBeenCalled();
      open();
      expect(mocks.cancelFocusRetry).toHaveBeenCalledOnce();
    });

    it("restores nothing when no element was remembered", () => {
      renderCommandCenter();
      open();
      pressKey("Escape");
      expect(mocks.focusRetries).toEqual([]);
    });
  });

  describe("on a phone", () => {
    beforeEach(() => {
      mocks.isNative = true;
      mocks.compact = true;
    });

    it("presents in a bottom sheet with touch-height rows instead of the web overlay", () => {
      renderCommandCenter([actionContribution("settings", "Settings")]);
      open();
      expect(screen.getByTestId("command-center-sheet")).toBeTruthy();
      expect(screen.queryByTestId("command-center-panel")).toBeNull();
      expect(mocks.lists.at(-1)).toBe("bottom-sheet");
      expect(mocks.sheetVisibility.at(-1)).toEqual({ visible: true, isEnabled: true });
      expect(overlay().active).toBe(false);
      const { compact } = COMMAND_CENTER_LIST_METRICS;
      expect(list().getItemLayout(null, 1)).toEqual({
        index: 1,
        length: compact.singleLineRow,
        offset: compact.sectionTitle,
      });
    });

    it("handles keys from the field itself and runs the selection on submit", () => {
      const one = actionContribution("one", "One", { rank: 0 });
      const two = actionContribution("two", "Two", { rank: 1 });
      renderCommandCenter([one, two]);
      open();
      fireEvent.keyDown(input(), { key: "ArrowDown" });
      // The web text input used under test reports Enter as a key press and as a submit within
      // one event, so the run count is not meaningful here; which row ran is.
      fireEvent.keyDown(input(), { key: "Enter" });
      expect(two.run).toHaveBeenCalled();
      expect(one.run).not.toHaveBeenCalled();
      expect(isOpen()).toBe(false);
    });

    it("shows the file scope, loading state and errors in the sheet too", () => {
      mocks.fileSearch.loading = true;
      mocks.fileSearch.error = "Directory is not readable";
      renderCommandCenter();
      open("files");
      expect(input().placeholder).toBe("Search files...");
      expect(screen.getByTestId("command-center-files-scope")).toBeTruthy();
      expect(screen.getByTestId("command-center-file-search-loading")).toBeTruthy();
      expect(screen.getByTestId("command-center-file-search-error")).toBeTruthy();
    });

    it("does not use the web-only aria-pressed attribute for a choice's state", () => {
      renderCommandCenter([choiceContribution("opus", ["Model", "Opus"], true)]);
      open();
      type("model");
      const opus = screen.getByTestId("choice-opus");
      expect(opus.getAttribute("aria-label")).toBe("Model › Opus");
      expect(opus.getAttribute("aria-pressed")).toBeNull();
    });

    it("focuses the field once the sheet has had time to present", () => {
      vi.useFakeTimers();
      renderCommandCenter();
      open();
      const field = input();
      field.blur();
      act(() => {
        vi.advanceTimersByTime(299); // virtual time
      });
      expect(document.activeElement).not.toBe(field);
      act(() => {
        vi.advanceTimersByTime(1); // virtual time
      });
      expect(document.activeElement).toBe(field);
    });
  });
});
