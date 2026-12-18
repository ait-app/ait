/**
 * @vitest-environment jsdom
 */
import { i18n } from "@/i18n/i18next";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import React, { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardActionDefinition } from "@/keyboard/keyboard-action-dispatcher";
import {
  KeyboardActionDispatcherProvider,
  useKeyboardActionDispatcher,
} from "@/keyboard/keyboard-action-dispatcher-context";
import type { WorkspaceTabPresentation } from "@/screens/workspace/workspace-tab-presentation";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { buildDeterministicWorkspaceTabId } from "@/workspace-tabs/identity";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import {
  WorkspaceDesktopTabsRow,
  type WorkspaceDesktopTabRowItem,
  type WorkspaceDesktopTabsRowProps,
} from "./workspace-desktop-tabs-row";

interface LaunchItem {
  id: string;
  label: string;
  disabled: boolean;
  panelKind: string;
  shortcutActionId?: string;
  terminalIconKey?: string;
  Icon?: React.ComponentType<{ size: number; color: string }>;
  launch: (destination: { kind: "open"; paneId?: string }) => void;
}

interface SortableProps {
  data: Array<{ tab: WorkspaceTabDescriptor }>;
  disabled: boolean;
  externalDndContext: boolean;
  activeId: string | null;
  onDragEnd: (next: Array<{ tab: WorkspaceTabDescriptor }>) => void;
  getItemData?: (item: { tab: WorkspaceTabDescriptor }) => Record<string, unknown>;
  onNativeDragStart?: (itemData: Record<string, unknown>, x: number, y: number) => void;
  onNativeDragMove?: (itemData: Record<string, unknown>, x: number, y: number) => void;
  onNativeDragEnd?: (itemData: Record<string, unknown>, x: number, y: number) => void;
  onNativeDragCancel?: (itemData: Record<string, unknown>) => void;
}

const h = vi.hoisted(() => ({
  presentations: new Map<string, unknown>(),
  sortable: null as unknown,
  shortcutKeys: null as unknown,
  compactTimeAgo: "5m",
  launchCatalogInput: null as unknown,
  launchGroups: [] as unknown[],
}));

vi.mock("@/screens/workspace/workspace-tab-presentation", () => ({
  WorkspaceTabPresentationResolver: ({
    tab,
    children,
  }: {
    tab: { key: string };
    children: (presentation: unknown) => ReactNode;
  }) => <>{children(h.presentations.get(tab.key))}</>,
}));

vi.mock("@/components/sortable-inline-list", () => ({
  SortableInlineList: (
    props: {
      data: unknown[];
      keyExtractor: (item: unknown) => string;
      renderItem: (info: {
        item: unknown;
        index: number;
        dragHandleProps: undefined;
        isActive: boolean;
      }) => ReactNode;
    } & Record<string, unknown>,
  ) => {
    h.sortable = props;
    return (
      <div data-testid="sortable-tabs">
        {props.data.map((item, index) => (
          <div key={props.keyExtractor(item)} data-testid="tab-slot">
            {props.renderItem({ item, index, dragHandleProps: undefined, isActive: false })}
          </div>
        ))}
      </div>
    );
  },
}));

vi.mock("@/components/ui/context-menu", () => ({
  ContextMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  ContextMenuTrigger: ({
    children,
    testID,
    onPress,
    accessibilityLabel,
    "aria-selected": selected,
    style,
  }: {
    children: ReactNode;
    testID: string;
    onPress: () => void;
    accessibilityLabel: string;
    "aria-selected": boolean;
    style: () => Array<Record<string, unknown> | false>;
  }) => {
    const width = style()
      .filter((entry): entry is Record<string, unknown> => Boolean(entry))
      .map((entry) => entry.width)
      .find((value) => typeof value === "number");
    return (
      <button
        type="button"
        data-testid={testID}
        aria-label={accessibilityLabel}
        aria-selected={selected}
        data-width={String(width)}
        onClick={onPress}
      >
        {children}
      </button>
    );
  },
  ContextMenuContent: ({ children, testID }: { children: ReactNode; testID: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  ContextMenuItem: ({
    children,
    testID,
    disabled,
    onSelect,
    trailing,
    leading,
  }: {
    children: ReactNode;
    testID: string;
    disabled?: boolean;
    onSelect: () => void;
    trailing?: ReactNode;
    leading?: ReactNode;
  }) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onSelect}>
      {leading}
      {children}
      {trailing}
    </button>
  ),
  ContextMenuSeparator: () => <hr />,
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children, testID }: { children: ReactNode; testID: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    testID,
    disabled,
    onSelect,
    leading,
    trailing,
  }: {
    children: ReactNode;
    testID: string;
    disabled?: boolean;
    onSelect: () => void;
    leading?: ReactNode;
    trailing?: ReactNode;
  }) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onSelect}>
      {leading}
      {children}
      {trailing}
    </button>
  ),
  DropdownMenuLabel: ({ children }: { children: ReactNode }) => (
    <div data-testid="menu-group-label">{children}</div>
  ),
  DropdownMenuSeparator: () => <hr data-testid="menu-group-separator" />,
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: ({ children, testID }: { children: ReactNode; testID: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));

vi.mock("@/components/ui/pane-content-toolbar", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("@/components/ui/pane-content-toolbar")),
  ToolbarControls: ({ children }: { children: ReactNode }) => (
    <div data-testid="pane-toolbar-actions">{children}</div>
  ),
  ToolbarButton: ({
    children,
    label,
    testID,
    selected,
    shortcut,
    onPress,
  }: {
    children: ReactNode;
    label: string;
    testID: string;
    selected?: boolean;
    shortcut?: unknown;
    onPress?: () => void;
  }) => (
    <button
      type="button"
      data-testid={testID}
      aria-label={label}
      aria-pressed={selected === true}
      data-shortcut={shortcut ? JSON.stringify(shortcut) : ""}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));

vi.mock("@/components/ui/shortcut", () => ({
  Shortcut: ({ chord }: { chord: unknown }) => (
    <span data-testid="shortcut">{JSON.stringify(chord)}</span>
  ),
}));

vi.mock("@/components/ui/trailing-action-scrim", () => ({ TrailingActionScrim: () => null }));

vi.mock("@/components/ui/horizontal-scroll-boundary", () => ({
  useHorizontalScrollBoundary: () => ({
    onLayout: () => undefined,
    onContentSizeChange: () => undefined,
    onScroll: () => undefined,
    leftShadeStyle: null,
    rightShadeStyle: null,
  }),
  HorizontalScrollBoundaryShades: ({ visible }: { visible: boolean }) => (
    <div data-testid="tabs-scroll-shades" data-visible={String(visible)} />
  ),
}));

vi.mock("@/components/sharing/share-manager-sheet", () => ({
  ShareManagerSheet: ({ target }: { target: { resourceKey: string } }) => (
    <div data-testid="sharing-target">{target.resourceKey}</div>
  ),
}));
vi.mock("@/sharing/share-lists", () => ({ useAgentShares: () => [] }));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="closing-spinner" />,
}));

vi.mock("@/components/status-ring", () => ({
  StatusRing: ({ backdrop }: { backdrop: string }) => (
    <span data-testid="status-ring" data-backdrop={backdrop} />
  ),
}));

vi.mock("@/components/terminal-profile-icon", () => ({
  TerminalProfileIcon: ({ iconKey }: { iconKey: string }) => (
    <span data-testid="terminal-profile-icon" data-icon-key={iconKey} />
  ),
}));

vi.mock("react-native-reanimated", async () => {
  const { ScrollView } = await vi.importActual<typeof import("react-native")>("react-native");
  return { default: { ScrollView } };
});

vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => h.shortcutKeys }));

vi.mock("@/hooks/use-compact-time-ago", () => ({ useCompactTimeAgo: () => h.compactTimeAgo }));

vi.mock("@/constants/layout", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("@/constants/layout")),
  useIsCompactFormFactor: () => false,
}));

vi.mock("@/workspace-tabs/launcher", () => ({
  useWorkspaceTabLaunchCatalog: (input: unknown) => {
    h.launchCatalogInput = input;
    return h.launchGroups;
  },
}));

// The shared icon stub does not carry every icon this row draws.
vi.mock("lucide-react-native", async () => {
  const Icon = () => null;
  return {
    ...(await vi.importActual<Record<string, unknown>>("lucide-react-native")),
    Users: Icon,
    ArrowRightToLine: Icon,
    Columns2: Icon,
    CopyX: Icon,
    Maximize: Icon,
    Minimize: Icon,
    Rows2: Icon,
  };
});

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

const SERVER_ID = "server-1";
const WORKSPACE_ID = "ws-1";
const PANE_ID = "pane-main";

function TabGlyph({ color }: { color: string }) {
  return <span data-testid="tab-glyph" data-color={color} />;
}

function tab(tabId: string, target: WorkspaceTabTarget): WorkspaceTabDescriptor {
  return { key: tabId, tabId, kind: target.kind, target };
}

function present(
  descriptor: WorkspaceTabDescriptor,
  overrides: Partial<WorkspaceTabPresentation> = {},
): void {
  h.presentations.set(descriptor.key, {
    key: descriptor.key,
    kind: descriptor.kind,
    label: descriptor.tabId,
    subtitle: "",
    tooltip: `${descriptor.tabId} tooltip`,
    modified: false,
    showCloseButton: true,
    titleState: "ready",
    icon: TabGlyph,
    statusBucket: null,
    ...overrides,
  });
}

function item(
  descriptor: WorkspaceTabDescriptor,
  overrides: Partial<WorkspaceDesktopTabRowItem> = {},
): WorkspaceDesktopTabRowItem {
  return {
    tab: descriptor,
    isActive: false,
    isCloseHovered: false,
    isClosingTab: false,
    ...overrides,
  };
}

function chipTestId(descriptor: WorkspaceTabDescriptor): string {
  const identity =
    descriptor.target.kind === "new_tab"
      ? descriptor.tabId
      : buildDeterministicWorkspaceTabId(descriptor.target);
  return `workspace-tab-${identity}`;
}

function chip(descriptor: WorkspaceTabDescriptor): HTMLElement {
  return screen.getByTestId(chipTestId(descriptor));
}

function fireLayout(element: Element, width: number): void {
  const handler = (element as unknown as Record<string, unknown>).__reactLayoutHandler;
  if (typeof handler !== "function") throw new Error("Element does not listen for layout");
  act(() => {
    (handler as (event: unknown) => void)({
      nativeEvent: { layout: { x: 0, y: 0, width, height: 36 } },
    });
  });
}

function measurementRoot(): HTMLElement {
  return screen.getByTestId("workspace-tabs-row").firstElementChild as HTMLElement;
}

/** Reports the row width and every pending label width, as the browser's layout pass would. */
function measure(rowWidth = 900, labelWidth = 60): void {
  fireLayout(screen.getByTestId("workspace-tabs-row"), rowWidth);
  for (const label of Array.from(measurementRoot().children)) {
    fireLayout(label, labelWidth);
  }
}

function sortable(): SortableProps {
  if (!h.sortable) throw new Error("Tabs list never rendered");
  return h.sortable as SortableProps;
}

let dispatcher: ReturnType<typeof useKeyboardActionDispatcher> | null = null;

function DispatcherProbe() {
  dispatcher = useKeyboardActionDispatcher();
  return null;
}

function dispatchNewTabShortcut(): boolean {
  let handled = false;
  act(() => {
    handled =
      dispatcher?.dispatch({
        id: "workspace.tab.menu.open",
        scope: "workspace",
      } as KeyboardActionDefinition) ?? false;
  });
  return handled;
}

function makeHandlers() {
  return {
    setHoveredCloseTabKey: vi.fn(),
    onNavigateTab: vi.fn(),
    onCloseTab: vi.fn(),
    onCopyResumeCommand: vi.fn(),
    onCopyAgentId: vi.fn(),
    onCopyTerminalId: vi.fn(),
    onCopyFilePath: vi.fn(),
    onReloadAgent: vi.fn(),
    onRenameTab: vi.fn(),
    onCloseTabsToLeft: vi.fn(),
    onCloseTabsToRight: vi.fn(),
    onCloseOtherTabs: vi.fn(),
    onCreateNewTab: vi.fn(),
    onReorderTabs: vi.fn(),
    onExitFocusMode: vi.fn(),
  };
}

type RowOverrides = Partial<WorkspaceDesktopTabsRowProps>;

function renderRow(tabs: WorkspaceDesktopTabRowItem[], overrides: RowOverrides = {}) {
  const handlers = makeHandlers();
  const build = (nextTabs: WorkspaceDesktopTabRowItem[], nextOverrides: RowOverrides) => (
    <KeyboardActionDispatcherProvider>
      <DispatcherProbe />
      <WorkspaceDesktopTabsRow
        paneId={PANE_ID}
        isFocused
        normalizedServerId={SERVER_ID}
        normalizedWorkspaceId={WORKSPACE_ID}
        focusModeEnabled={false}
        {...handlers}
        {...nextOverrides}
        tabs={nextTabs}
      />
    </KeyboardActionDispatcherProvider>
  );
  const view = render(build(tabs, overrides));
  return {
    handlers,
    rerender: (nextTabs: WorkspaceDesktopTabRowItem[], nextOverrides: RowOverrides = overrides) => {
      view.rerender(build(nextTabs, nextOverrides));
    },
  };
}

const agentA = tab("tab-agent-a", { kind: "agent", agentId: "agent-a-1234567" });
const terminal = tab("tab-terminal", { kind: "terminal", terminalId: "term-1" });
const file = tab("tab-file", { kind: "file", path: "/repo/app/src/main.ts" });

function t(key: string): string {
  return i18n.t(key);
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.presentations.clear();
  h.sortable = null;
  h.shortcutKeys = null;
  h.compactTimeAgo = "5m";
  h.launchCatalogInput = null;
  h.launchGroups = [];
  present(agentA, { label: "Fix login" });
  present(terminal, { label: "zsh" });
  present(file, { label: "main.ts" });
});

afterEach(() => {
  cleanup();
  dispatcher = null;
  useSessionStore.getState().clearSession(SERVER_ID);
  vi.unstubAllGlobals();
});

describe("WorkspaceDesktopTabsRow", () => {
  it("places sharing outside scrolling tabs only for an active owner Agent", () => {
    const store = useSessionStore.getState();
    store.initializeSession(SERVER_ID, null);
    const id = "agent-a-1234567";
    const agent = { id, title: "Fix login", archivedAt: null } as unknown as Agent;
    store.setAgents(SERVER_ID, new Map([[id, agent]]));
    const tabs = [item(agentA, { isActive: true }), item(terminal)];
    const { rerender } = renderRow(tabs);
    measure();
    const action = screen.getByLabelText(t("sharing.action"));
    expect(screen.getByTestId("workspace-tabs-row").contains(action)).toBe(true);
    expect(screen.getByTestId("workspace-tabs-scroll").contains(action)).toBe(false);
    fireEvent.click(action);
    expect(screen.getByTestId("sharing-target").textContent).toBe(id);
    rerender([item(agentA), item(terminal, { isActive: true })]);
    expect(screen.queryByTestId("sharing-target")).toBeNull();
    expect(screen.queryByLabelText(t("sharing.action"))).toBeNull();
    rerender(tabs, { normalizedServerId: "shared:guest" });
    expect(screen.queryByLabelText(t("sharing.action"))).toBeNull();
    rerender(tabs);
    act(() => store.setAgents(SERVER_ID, new Map([[id, { ...agent, archivedAt: new Date() }]])));
    expect(screen.queryByLabelText(t("sharing.action"))).toBeNull();
  });

  it("shows tabs only once the row and every label have been measured", () => {
    renderRow([item(agentA, { isActive: true }), item(terminal)]);
    expect(screen.queryByTestId(chipTestId(agentA))).toBeNull();
    expect(Array.from(measurementRoot().children).map((label) => label.textContent)).toEqual([
      "Fix login",
      "zsh",
    ]);

    fireLayout(screen.getByTestId("workspace-tabs-row"), 900);
    fireLayout(measurementRoot().children[0], 60);
    expect(screen.queryByTestId(chipTestId(agentA))).toBeNull();

    fireLayout(measurementRoot().children[1], 30);

    expect(chip(agentA).getAttribute("aria-selected")).toBe("true");
    expect(chip(terminal).getAttribute("aria-selected")).toBe("false");
    expect(within(chip(agentA)).getByText("Fix login")).toBeTruthy();
    // icon 14 + gap 4 + padding 16 + label 60 + allowance 4. The short label gets the same
    // treatment, below the 96 minimum that only a long label is cut down to.
    expect(chip(agentA).getAttribute("data-width")).toBe("98");
    expect(chip(terminal).getAttribute("data-width")).toBe("68");
  });

  it("ignores empty measurements", () => {
    renderRow([item(terminal)]);

    fireLayout(screen.getByTestId("workspace-tabs-row"), 900);
    fireLayout(measurementRoot().children[0], 0);

    expect(screen.queryByTestId(chipTestId(terminal))).toBeNull();
  });

  it("navigates on press and closes on middle click only", () => {
    const { handlers } = renderRow([item(agentA), item(terminal)]);
    measure();

    fireEvent.click(chip(terminal));
    expect(handlers.onNavigateTab).toHaveBeenCalledWith(terminal.tabId);

    const frame = chip(terminal).parentElement as HTMLElement;
    fireEvent(frame, new MouseEvent("auxclick", { bubbles: true, button: 2 }));
    expect(handlers.onCloseTab).not.toHaveBeenCalled();
    fireEvent(frame, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(handlers.onCloseTab).toHaveBeenCalledWith(terminal.tabId);
  });

  it("closes a tab from its close button and reports close hover to the owner", () => {
    const { handlers } = renderRow([item(agentA), item(terminal)]);
    measure();
    const closeButton = screen.getByTestId("workspace-terminal-close-term-1");
    expect(closeButton.getAttribute("aria-label")).toBe(t("workspace.tabs.menu.close"));

    fireEvent.mouseEnter(closeButton);
    fireEvent.mouseMove(closeButton);
    expect(handlers.setHoveredCloseTabKey).toHaveBeenLastCalledWith(terminal.key);

    fireEvent.mouseLeave(closeButton);
    const clear = handlers.setHoveredCloseTabKey.mock.calls.at(-1)?.[0] as (
      current: string | null,
    ) => string | null;
    expect(clear(terminal.key)).toBeNull();
    expect(clear(agentA.key)).toBe(agentA.key);

    fireEvent.click(closeButton);
    expect(handlers.onCloseTab).toHaveBeenCalledWith(terminal.tabId);
    expect(handlers.onNavigateTab).not.toHaveBeenCalled();
  });

  it("shows a spinner and blocks the close button while a tab is closing", () => {
    const { handlers } = renderRow([item(agentA), item(terminal, { isClosingTab: true })]);
    measure();
    const closeButton = screen.getByTestId("workspace-terminal-close-term-1");

    expect(within(closeButton).getByTestId("closing-spinner")).toBeTruthy();
    expect(closeButton.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(closeButton);
    expect(handlers.onCloseTab).not.toHaveBeenCalled();
  });

  it("omits the close button for panels that cannot be closed", () => {
    present(file, { label: "main.ts", showCloseButton: false });
    renderRow([item(file), item(terminal)]);
    measure();

    expect(screen.queryByTestId(/^workspace-file-close-/)).toBeNull();
    expect(screen.getByTestId("workspace-terminal-close-term-1")).toBeTruthy();
  });

  it("runs the context menu actions of an agent tab", () => {
    const { handlers } = renderRow([item(terminal), item(agentA), item(file)]);
    measure();
    const menu = within(screen.getByTestId(`workspace-tab-context-${agentA.tabId}`));
    const base = `workspace-tab-context-${agentA.tabId}`;

    fireEvent.click(menu.getByTestId(`${base}-copy-resume-command`));
    expect(handlers.onCopyResumeCommand).toHaveBeenCalledWith("agent-a-1234567");
    fireEvent.click(menu.getByTestId(`${base}-copy-agent-id`));
    expect(handlers.onCopyAgentId).toHaveBeenCalledWith("agent-a-1234567");
    fireEvent.click(menu.getByTestId(`${base}-rename`));
    expect(handlers.onRenameTab).toHaveBeenCalledWith(agentA);
    fireEvent.click(menu.getByTestId(`${base}-reload-agent`));
    expect(handlers.onReloadAgent).toHaveBeenCalledWith("agent-a-1234567");
    fireEvent.click(menu.getByTestId(`${base}-close-left`));
    expect(handlers.onCloseTabsToLeft).toHaveBeenCalledWith(agentA.tabId);
    fireEvent.click(menu.getByTestId(`${base}-close-right`));
    expect(handlers.onCloseTabsToRight).toHaveBeenCalledWith(agentA.tabId);
    fireEvent.click(menu.getByTestId(`${base}-close-others`));
    expect(handlers.onCloseOtherTabs).toHaveBeenCalledWith(agentA.tabId);
    fireEvent.click(menu.getByTestId(`${base}-close`));
    expect(handlers.onCloseTab).toHaveBeenCalledWith(agentA.tabId);
  });

  it("offers id and path copies that fit terminal and file tabs", () => {
    const store = useSessionStore.getState();
    store.initializeSession(SERVER_ID, null);
    store.setWorkspaces(
      SERVER_ID,
      new Map([
        [
          WORKSPACE_ID,
          { id: WORKSPACE_ID, workspaceDirectory: "/repo/app" } as unknown as WorkspaceDescriptor,
        ],
      ]),
    );
    const { handlers } = renderRow([item(terminal), item(file)]);
    measure();

    fireEvent.click(screen.getByTestId(`workspace-tab-context-${terminal.tabId}-copy-terminal-id`));
    expect(handlers.onCopyTerminalId).toHaveBeenCalledWith("term-1");

    fireEvent.click(screen.getByTestId(`workspace-tab-context-${file.tabId}-copy-relative-path`));
    expect(handlers.onCopyFilePath).toHaveBeenLastCalledWith("src/main.ts");
    fireEvent.click(screen.getByTestId(`workspace-tab-context-${file.tabId}-copy-absolute-path`));
    expect(handlers.onCopyFilePath).toHaveBeenLastCalledWith("/repo/app/src/main.ts");
    // The first tab has nothing to its left, the last nothing to its right.
    expect(screen.getByTestId(`workspace-tab-context-${terminal.tabId}-close-left`)).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByTestId(`workspace-tab-context-${file.tabId}-close-right`)).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("describes an agent tab with a single-line title, its short id and last activity", () => {
    const longTitle = `Investigate\n  the   flaky ${"very ".repeat(20)}long test`;
    present(agentA, { label: "Fix login", tooltip: longTitle });
    renderRow([item(agentA), item(terminal)]);
    measure();
    const singleLine = longTitle.replace(/\s+/g, " ").trim();
    const tooltip = within(
      screen.getByTestId(
        `workspace-tab-tooltip-${buildDeterministicWorkspaceTabId(agentA.target)}`,
      ),
    );

    expect(chip(agentA).getAttribute("aria-label")).toBe(singleLine);
    expect(tooltip.getByText(`${singleLine.slice(0, 79).trimEnd()}…`)).toBeTruthy();
    expect(tooltip.getByText("agent-a")).toBeTruthy();
    expect(tooltip.getByText("5m ago")).toBeTruthy();
    expect(
      within(
        screen.getByTestId(
          `workspace-tab-tooltip-${buildDeterministicWorkspaceTabId(terminal.target)}`,
        ),
      ).getByText("tab-terminal tooltip"),
    ).toBeTruthy();
  });

  it.each([
    { compact: "now", shown: "just now" },
    { compact: "yesterday", shown: "yesterday" },
  ])("words the agent's last activity '$compact' as '$shown'", ({ compact, shown }) => {
    h.compactTimeAgo = compact;
    renderRow([item(agentA)]);
    measure();

    expect(screen.getByText(shown)).toBeTruthy();
  });

  it("leaves out the activity when the agent has none", () => {
    h.compactTimeAgo = "";
    const store = useSessionStore.getState();
    store.initializeSession(SERVER_ID, null);
    store.setAgents(
      SERVER_ID,
      new Map([
        ["agent-a-1234567", { id: "agent-a-1234567", lastActivityAt: null } as unknown as Agent],
      ]),
    );
    renderRow([item(agentA)]);
    measure();

    const tooltip = within(
      screen.getByTestId(
        `workspace-tab-tooltip-${buildDeterministicWorkspaceTabId(agentA.target)}`,
      ),
    );
    expect(tooltip.getByText("agent-a")).toBeTruthy();
    expect(tooltip.queryByText("·")).toBeNull();
  });

  it("measures loading tabs by their kind's fallback label and shows a skeleton instead", () => {
    const loading = [
      tab("t-new", { kind: "new_tab" }),
      tab("t-draft", { kind: "draft", draftId: "draft-1" }),
      tab("t-setup", { kind: "setup", workspaceId: WORKSPACE_ID }),
      terminal,
      file,
      tab("t-diff", { kind: "working_diff" }),
      tab("t-files", { kind: "files" }),
      tab("t-pr", { kind: "pull_request" }),
      tab("t-bot", { kind: "bot" }),
      tab("t-notebook", { kind: "notebook" }),
      tab("t-settings", { kind: "settings" }),
      tab("t-schedule", { kind: "schedule" }),
      agentA,
    ];
    for (const descriptor of loading) present(descriptor, { titleState: "loading", label: "" });
    renderRow(loading.map((descriptor) => item(descriptor)));

    expect(Array.from(measurementRoot().children).map((label) => label.textContent)).toEqual([
      t("workspace.tabs.actions.newTab"),
      t("workspace.tabs.fallback.newAgent"),
      t("workspace.tabs.fallback.setup"),
      t("workspace.tabs.fallback.terminal"),
      "main.ts",
      t("panels.diff.changesLabel"),
      t("panels.files.label"),
      t("panels.pullRequest.label"),
      t("bots.title"),
      t("panels.notebook.label"),
      t("settings.title"),
      t("schedules.product.schedule"),
      t("workspace.tabs.fallback.agent"),
    ]);

    measure(2400);
    expect(chip(terminal).textContent).toBe("");
    expect(chip(terminal).getAttribute("aria-label")).toBe(t("common.states.loading"));
  });

  it("marks modified tabs and reserves room for the marker", () => {
    present(file, { label: "main.ts", modified: true });
    renderRow([item(file), item(terminal)]);
    measure();
    const identity = buildDeterministicWorkspaceTabId(file.target);

    expect(
      screen.getByTestId(`workspace-tab-modified-${identity}`).getAttribute("aria-label"),
    ).toBe(t("workspace.tabs.modified"));
    // 12 more than an unmodified tab with the same label: the dot and its gap.
    expect(chip(file).getAttribute("data-width")).toBe("110");
  });

  it("keeps the measured label on screen until a renamed tab is measured again", () => {
    const view = renderRow([item(agentA), item(terminal)]);
    measure();

    present(agentA, { label: "Fix logout" });
    view.rerender([item(agentA), item(terminal)]);
    expect(within(chip(agentA)).getByText("Fix login")).toBeTruthy();

    measure();
    expect(within(chip(agentA)).getByText("Fix logout")).toBeTruthy();
  });

  it("drops a closed tab once the remaining tabs are measured", () => {
    const view = renderRow([item(agentA), item(terminal)]);
    measure();

    view.rerender([item(terminal)]);
    measure();

    expect(screen.queryByTestId(chipTestId(agentA))).toBeNull();
    expect(chip(terminal)).toBeTruthy();
    expect(sortable().disabled).toBe(true);
  });

  it("shrinks tabs to fit and falls back to scrolling when even minimum widths do not fit", () => {
    renderRow([item(agentA), item(terminal), item(file)]);

    measure(360, 100);
    // 360 minus the inline button (36), padding (8) and slot margins (12) leaves 304.
    expect(
      [agentA, terminal, file].map((descriptor) => chip(descriptor).getAttribute("data-width")),
    ).toEqual(["101", "102", "101"]);
    expect(screen.getByTestId("tabs-scroll-shades").getAttribute("data-visible")).toBe("false");
    expect(screen.queryByTestId("pane-toolbar-actions")).toBeNull();
    expect(screen.getByTestId("workspace-new-tab-button")).toBeTruthy();

    measure(344, 100);
    expect(chip(agentA).getAttribute("data-width")).toBe("96");
    expect(screen.getByTestId("tabs-scroll-shades").getAttribute("data-visible")).toBe("false");

    measure(343, 100);
    expect(chip(agentA).getAttribute("data-width")).toBe("96");
    expect(screen.getByTestId("tabs-scroll-shades").getAttribute("data-visible")).toBe("true");
    // The inline button would scroll away, so the toolbar keeps one in reach.
    expect(
      within(screen.getByTestId("pane-toolbar-actions")).getByTestId("workspace-new-tab-button"),
    ).toBeTruthy();
    expect(screen.getAllByTestId("workspace-new-tab-button")).toHaveLength(1);
  });

  it("scrolls overflowing tabs in both directions with the vertical mouse wheel", () => {
    renderRow([item(agentA), item(terminal), item(file)]);
    measure(200, 100);
    const scroller = screen.getByTestId("workspace-tabs-scroll");
    Object.defineProperties(scroller, {
      clientWidth: { value: 164 },
      scrollWidth: { value: 308 },
    });

    const scroll = vi.fn();
    scroller.scroll = scroll;
    expect(fireEvent.wheel(chip(agentA), { deltaY: 60 })).toBe(false);
    expect(scroll).toHaveBeenLastCalledWith({ left: 60, behavior: "smooth" });
    // A second notch arrives while the first glide is still at 20px.
    scroller.scrollLeft = 20;
    fireEvent.wheel(chip(agentA), { deltaY: 60 });
    expect(scroll).toHaveBeenLastCalledWith({ left: 120, behavior: "smooth" });
    scroller.scrollLeft = 48;
    expect(fireEvent.wheel(chip(agentA), { deltaY: -20 })).toBe(false);
    expect(scroll).toHaveBeenLastCalledWith({ left: 28, behavior: "smooth" });
    expect(fireEvent.wheel(chip(agentA), { deltaY: -8 })).toBe(false);
    expect(scroller.scrollLeft).toBe(40);
    expect(fireEvent.wheel(chip(agentA), { deltaX: 20, deltaY: 2 })).toBe(true);
    expect(fireEvent.wheel(chip(agentA), { deltaY: 20, ctrlKey: true })).toBe(true);
    expect(scroller.scrollLeft).toBe(40);

    measure(900, 100);
    expect(fireEvent.wheel(chip(agentA), { deltaY: 60 })).toBe(true);
    expect(scroller.scrollLeft).toBe(40);
  });

  it("offers focus mode exit and reserves its measured width", () => {
    h.shortcutKeys = [["mod", "shift", "F"]];
    const { handlers } = renderRow([item(agentA), item(terminal), item(file)], {
      focusModeEnabled: true,
    });
    const exit = screen.getByTestId("workspace-exit-focus-mode");
    expect(exit.getAttribute("aria-label")).toBe(t("workspace.tabs.actions.exitFocusMode"));
    expect(exit.getAttribute("data-shortcut")).toBe(JSON.stringify(h.shortcutKeys));

    measure(420, 100);
    expect(chip(agentA).getAttribute("data-width")).toBe("121");
    fireLayout(exit.parentElement as HTMLElement, 60);
    expect(chip(agentA).getAttribute("data-width")).toBe("101");

    fireEvent.click(exit);
    expect(handlers.onExitFocusMode).toHaveBeenCalledOnce();
  });

  it("hides focus mode exit outside focus mode", () => {
    renderRow([item(agentA)]);

    expect(screen.queryByTestId("workspace-exit-focus-mode")).toBeNull();
  });

  it("offers pane split and maximize actions when the pane supports them", () => {
    h.shortcutKeys = [["mod", "D"]];
    const onSplitRight = vi.fn();
    const onSplitDown = vi.fn();
    const onTogglePaneMaximized = vi.fn();
    const view = renderRow([item(agentA)], {
      showPaneSplitActions: true,
      showPaneMaximizeAction: true,
      onSplitRight,
      onSplitDown,
      onTogglePaneMaximized,
    });

    fireEvent.click(screen.getByTestId("workspace-split-pane-right"));
    expect(onSplitRight).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("workspace-split-pane-down"));
    expect(onSplitDown).toHaveBeenCalledOnce();
    expect(
      within(screen.getByTestId("workspace-split-pane-down")).getByTestId("shortcut").textContent,
    ).toBe(JSON.stringify(h.shortcutKeys));

    const maximize = screen.getByTestId("workspace-maximize-pane");
    expect(maximize.getAttribute("aria-label")).toBe(t("workspace.tabs.actions.maximizePane"));
    expect(maximize.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(maximize);
    expect(onTogglePaneMaximized).toHaveBeenCalledOnce();

    view.rerender([item(agentA)], {
      showPaneSplitActions: true,
      showPaneMaximizeAction: true,
      paneMaximized: true,
      onSplitRight,
      onSplitDown,
      onTogglePaneMaximized,
    });
    const restore = screen.getByTestId("workspace-restore-pane");
    expect(restore.getAttribute("aria-label")).toBe(t("workspace.tabs.actions.restorePane"));
    expect(restore.getAttribute("aria-pressed")).toBe("true");
  });

  it("shows no pane actions without handlers for them", () => {
    renderRow([item(agentA)], { showPaneSplitActions: true, showPaneMaximizeAction: true });

    expect(screen.queryByTestId("pane-toolbar-actions")).toBeNull();
  });

  it("opens a new tab on the shortcut only in the pane that owns shortcuts", () => {
    const view = renderRow([item(agentA)]);
    expect(dispatchNewTabShortcut()).toBe(true);
    expect(view.handlers.onCreateNewTab).toHaveBeenCalledWith({ paneId: PANE_ID });

    view.rerender([item(agentA)], { isFocused: false });
    expect(dispatchNewTabShortcut()).toBe(false);
    expect(view.handlers.onCreateNewTab).toHaveBeenCalledOnce();

    view.rerender([item(agentA)], { isFocused: false, ownsKeyboardShortcuts: true });
    expect(dispatchNewTabShortcut()).toBe(true);
  });

  it("lists launcher items for the pane and launches them into it", () => {
    const launchAgent = vi.fn();
    const launchTerminal = vi.fn();
    const groups: Array<{ id: string; label: string | null; items: LaunchItem[] }> = [
      {
        id: "tabs",
        label: null,
        items: [
          {
            id: "agent",
            label: "New agent",
            disabled: false,
            panelKind: "draft",
            shortcutActionId: "workspace-agent-new",
            Icon: TabGlyph,
            launch: launchAgent,
          },
        ],
      },
      {
        id: "terminal-profiles",
        label: "Terminals",
        items: [
          {
            id: "terminal-zsh",
            label: "zsh",
            disabled: true,
            panelKind: "terminal",
            terminalIconKey: "zsh",
            launch: launchTerminal,
          },
          { id: "plain", label: "Plain", disabled: false, panelKind: "notebook", launch: vi.fn() },
        ],
      },
    ];
    h.launchGroups = groups;
    h.shortcutKeys = [["mod", "T"]];
    renderRow([item(agentA), item(terminal)], { host: "explorer", launchPurpose: "supporting" });
    measure();

    expect(h.launchCatalogInput).toEqual({
      serverId: SERVER_ID,
      purpose: "supporting",
      host: "explorer",
      surface: "menu",
      panePanelKinds: ["agent", "terminal"],
    });
    const menu = within(screen.getByTestId("workspace-new-tab-menu"));
    expect(menu.getByTestId("menu-group-label").textContent).toBe("Terminals");
    expect(menu.getAllByTestId("menu-group-separator")).toHaveLength(1);
    expect(
      within(menu.getByTestId("workspace-new-tab-menu-agent")).getByTestId("shortcut").textContent,
    ).toBe(JSON.stringify(h.shortcutKeys));
    expect(
      within(menu.getByTestId("workspace-new-tab-menu-terminal-zsh"))
        .getByTestId("terminal-profile-icon")
        .getAttribute("data-icon-key"),
    ).toBe("zsh");
    expect(menu.getByTestId("workspace-new-tab-menu-terminal-zsh")).toHaveProperty(
      "disabled",
      true,
    );

    fireEvent.click(menu.getByTestId("workspace-new-tab-menu-agent"));
    expect(launchAgent).toHaveBeenCalledWith({ kind: "open", paneId: PANE_ID });
    expect(launchTerminal).not.toHaveBeenCalled();
  });

  it("reports reorders and tags tabs with their pane for cross-pane drags", () => {
    const { handlers } = renderRow([item(agentA), item(terminal)]);
    measure();
    const list = sortable();
    expect(list.disabled).toBe(false);
    expect(list.getItemData?.(list.data[1])).toEqual({
      kind: "workspace-tab",
      paneId: PANE_ID,
      tabId: terminal.tabId,
    });
    expect(list.getItemData?.({ tab: file })).toEqual({
      kind: "workspace-tab",
      paneId: PANE_ID,
      tabId: file.tabId,
    });
    expect(list.onNativeDragStart).toBeUndefined();

    act(() => {
      list.onDragEnd([list.data[1], list.data[0]]);
    });
    expect(handlers.onReorderTabs).toHaveBeenCalledWith([terminal, agentA]);
  });

  it("has no drag identity without a pane and stays draggable inside an outer drag context", () => {
    renderRow([item(agentA)], { paneId: undefined, externalDndContext: true });
    measure();

    expect(sortable().getItemData).toBeUndefined();
    expect(sortable().disabled).toBe(false);
    expect(sortable().externalDndContext).toBe(true);
  });

  it("forwards native tab drags with the pane they started in", () => {
    const onNativeTabDragStart = vi.fn();
    const onNativeTabDragMove = vi.fn();
    const onNativeTabDragEnd = vi.fn();
    const onNativeTabDragCancel = vi.fn();
    renderRow([item(agentA), item(terminal)], {
      onNativeTabDragStart,
      onNativeTabDragMove,
      onNativeTabDragEnd,
      onNativeTabDragCancel,
    });
    measure();
    const list = sortable();
    const data = { tabId: terminal.tabId };

    list.onNativeDragStart?.(data, 1, 2);
    list.onNativeDragMove?.(data, 3, 4);
    list.onNativeDragEnd?.(data, 5, 6);
    list.onNativeDragCancel?.(data);
    expect(onNativeTabDragStart).toHaveBeenCalledWith(PANE_ID, terminal.tabId, 1, 2);
    expect(onNativeTabDragMove).toHaveBeenCalledWith(PANE_ID, terminal.tabId, 3, 4);
    expect(onNativeTabDragEnd).toHaveBeenCalledWith(PANE_ID, terminal.tabId, 5, 6);
    expect(onNativeTabDragCancel).toHaveBeenCalledWith(PANE_ID, terminal.tabId);

    // Drags of anything that is not a tab are not this row's business.
    list.onNativeDragStart?.({ tabId: 7 }, 0, 0);
    list.onNativeDragMove?.({}, 0, 0);
    list.onNativeDragEnd?.({}, 0, 0);
    list.onNativeDragCancel?.({});
    expect(onNativeTabDragStart).toHaveBeenCalledOnce();
    expect(onNativeTabDragMove).toHaveBeenCalledOnce();
    expect(onNativeTabDragEnd).toHaveBeenCalledOnce();
    expect(onNativeTabDragCancel).toHaveBeenCalledOnce();
  });

  it("marks where a dragged tab would drop", () => {
    const view = renderRow([item(agentA), item(terminal)], {
      activeDragTabId: "tab-from-elsewhere",
      tabDropPreviewIndex: 1,
    });
    measure();
    // Each slot holds the chip frame, plus a drop indicator where the tab would land.
    const slotSizes = () =>
      screen.getAllByTestId("tab-slot").map((slot) => slot.firstElementChild?.children.length);
    expect(slotSizes()).toEqual([1, 2]);
    expect(sortable().activeId).toBe("tab-from-elsewhere");

    view.rerender([item(agentA), item(terminal)], {
      activeDragTabId: "tab-from-elsewhere",
      tabDropPreviewIndex: 2,
    });
    expect(slotSizes()).toEqual([1, 2]);
    expect(
      screen
        .getAllByTestId("tab-slot")[1]
        .firstElementChild?.lastElementChild?.contains(chip(terminal)),
    ).toBe(false);

    view.rerender([item(agentA), item(terminal)], {
      activeDragTabId: null,
      tabDropPreviewIndex: 1,
    });
    expect(slotSizes()).toEqual([1, 1]);
  });

  it("shows agent status on the tab icon", () => {
    present(agentA, { label: "Fix login", statusBucket: "running" });
    present(terminal, { label: "zsh", statusBucket: "needs_input" });
    present(file, { label: "main.ts", statusBucket: "failed" });
    renderRow([item(agentA, { isActive: true }), item(terminal), item(file)]);
    measure();

    const running = within(chip(agentA));
    expect(running.getByRole("progressbar").getAttribute("aria-label")).toBe("Agent running");
    // The ring knocks out of the focused active chip's fill.
    expect(running.getByTestId("status-ring").getAttribute("data-backdrop")).toBe("surface2");
    expect(within(chip(terminal)).queryByRole("progressbar")).toBeNull();
    expect(within(chip(file)).queryByTestId("status-ring")).toBeNull();
    // Glyph plus exactly one status marker for the failed and needs-input tabs.
    expect(within(chip(file)).getByTestId("tab-glyph").parentElement?.children.length).toBe(2);
    expect(within(chip(terminal)).getByTestId("tab-glyph").parentElement?.children.length).toBe(2);
    expect(within(chip(agentA)).getByTestId("tab-glyph").getAttribute("data-color")).not.toBe(
      within(chip(file)).getByTestId("tab-glyph").getAttribute("data-color"),
    );
  });
});
