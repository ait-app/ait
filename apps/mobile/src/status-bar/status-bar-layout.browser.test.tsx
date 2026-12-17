import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { DEFAULT_STATUS_BAR_ITEMS, type StatusBarItems } from "./items";
import { SHRINK_MIN_WIDTH } from "./parts";
import { StatusBar } from "./status-bar";

const state = vi.hoisted(() => ({
  items: null as StatusBarItems | null,
  branch: "feat/switchyard-very-long-branch-name-for-desktop-status-bar-truncation",
}));

vi.mock("expo-file-system", () => ({ File: class {}, Paths: {} }));
vi.mock("expo-file-system/legacy", () => ({}));
vi.mock("expo-sharing", () => ({}));
vi.mock("expo-router", () => ({
  Redirect: () => null,
  router: {
    back: vi.fn(),
    canGoBack: vi.fn(() => false),
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    setParams: vi.fn(),
  },
  useGlobalSearchParams: vi.fn(() => ({})),
  useLocalSearchParams: vi.fn(() => ({})),
  usePathname: vi.fn(() => "/"),
  useRootNavigationState: vi.fn(() => ({ key: "root" })),
  useRouter: vi.fn(() => ({
    back: vi.fn(),
    canGoBack: vi.fn(() => false),
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    setParams: vi.fn(),
  })),
}));
vi.mock("@/hooks/use-fine-pointer", () => ({ useHasFinePointer: () => true }));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: { statusBarItems: state.items, statusBarUsageMode: "auto" },
    updateSettings: vi.fn(async () => {}),
  }),
  useSettings: (select: (settings: Record<string, unknown>) => unknown) =>
    select({ openInSidePane: { diffs: false }, pullRequestOpenLocation: "explorer" }),
}));
vi.mock("@/host-monitor/use-host-monitor", () => ({
  useHostMonitor: () => ({
    host: { serverId: "local", label: "Lonnet的CachyOS" },
    hosts: [{ serverId: "local", label: "Lonnet的CachyOS" }],
    picked: null,
    onSelect: vi.fn(),
    open: false,
    onOpenChange: vi.fn(),
    connected: true,
    supported: true,
    restricted: false,
    failed: false,
    onRetry: vi.fn(),
    snapshot: {
      platform: "linux",
      cpuCount: 16,
      uptimeSeconds: 12 * 3600,
      current: {
        at: 1,
        cpuPercent: 19,
        memoryUsedBytes: 27 * 1024 ** 3,
        memoryTotalBytes: 64 * 1024 ** 3,
        rxBytesPerSecond: 1024,
        txBytesPerSecond: 512,
      },
      history: [],
      disks: [{ mount: "/", totalBytes: 100, availableBytes: 56 }],
    },
  }),
}));
vi.mock("@/host-monitor/view", () => ({ HostMonitorDetailsMenu: () => null }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ retryConnection: vi.fn() }),
  hasConfiguredLocalDaemonOverride: () => false,
  isHostRuntimeConnected: () => true,
  isHostRuntimeDirectoryLoading: () => false,
  isSharedResourceHost: () => false,
  isSharedResourceServerId: () => false,
  readInitialDaemonConnectionHint: () => null,
  sharedResourceServerId: (id: string) => id,
  useHostMutations: () => ({}),
  useHostRegistryLoaded: () => true,
  useHostRegistryStatus: () => "ready",
  useHostRuntimeAgentDirectoryStatus: () => "ready",
  useHostRuntimeClient: () => null,
  useHostRuntimeConnectionStatus: () => "online",
  useHostRuntimeConnectionStatuses: () => new Map(),
  useHostRuntimeIsConnected: () => true,
  useHostRuntimeLastError: () => null,
  useHostRuntimeSnapshot: () => null,
  useHosts: () => [{ serverId: "local", label: "Lonnet的CachyOS" }],
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  getLastWorkspaceSelection: () => null,
  navigateToLastWorkspace: () => false,
  navigateToWorkspace: () => "",
  useActiveWorkspaceSelection: () => ({ serverId: "local", workspaceId: "ws-1" }),
  useIsLastWorkspaceSelectionHydrated: () => true,
  useLastWorkspaceSelection: () => null,
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspaceFields: (_s: string, _w: string, project: (workspace: unknown) => unknown) =>
    project({
      projectKind: "git",
      workspaceDirectory: "/repo",
      gitRuntime: { currentBranch: state.branch, aheadOfOrigin: 0, behindOfOrigin: 0 },
      diffStat: { additions: 5, deletions: 0 },
      githubRuntime: { pullRequest: null },
      forge: "github",
    }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (store: { sessions: Record<string, unknown> }) => unknown) =>
    select({
      sessions: {
        local: {
          focusedAgentId: "agent-1",
          agents: new Map([
            [
              "agent-1",
              {
                lastUsage: {
                  contextWindowMaxTokens: 200_000,
                  contextWindowUsedTokens: 20_000,
                  totalCostUsd: 0.12,
                },
              },
            ],
          ]),
        },
      },
    }),
}));
vi.mock("@/task-board/use-task-board", () => ({
  useTaskBoard: () => ({ roots: [] }),
  useTaskBoardModel: () => ({
    roots: [
      { bucket: "running", agent: { title: "Running task" } },
      { bucket: "needs_input", agent: { title: "Waiting task" } },
      ...Array.from({ length: 15 }, (_, index) => ({
        bucket: "failed",
        agent: { title: `Failed ${index + 1}` },
      })),
    ],
  }),
}));
vi.mock("@/usage/sidebar-item", () => ({
  UsageSidebarItem: () => null,
  useOpenUsageSettings: () => vi.fn(),
  useUsageSummary: () => [
    {
      key: "antigravity:default",
      label: "Antigravity",
      icon: null,
      windows: [
        {
          key: "antigravity:default/1w",
          shortLabel: "1w",
          summary: "Weekly 89% used",
          resetsAt: null,
          percent: 89,
          percentText: "89%",
          tone: "ok",
        },
        {
          key: "antigravity:default/5h",
          shortLabel: "5h",
          summary: "5-hour 100% used",
          resetsAt: null,
          percent: 100,
          percentText: "100%",
          tone: "danger",
        },
      ],
    },
    {
      key: "claude:default",
      label: "Claude",
      icon: null,
      windows: [
        {
          key: "claude:default/5h",
          shortLabel: "5h",
          summary: "5-hour 28% used",
          resetsAt: null,
          percent: 28,
          percentText: "28%",
          tone: "ok",
        },
      ],
    },
    {
      key: "codex:default",
      label: "Codex",
      icon: null,
      windows: [
        {
          key: "codex:default/5h",
          shortLabel: "5h",
          summary: "5-hour 29% used",
          resetsAt: null,
          percent: 29,
          percentText: "29%",
          tone: "ok",
        },
      ],
    },
  ],
}));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({
  openComposerChanges: vi.fn(),
  openWorkspacePullRequest: vi.fn(),
}));
vi.mock("lucide-react-native", async (original) => {
  const { createElement } = await import("react");
  const actual = await original<Record<string, unknown>>();
  const icon =
    (name: string) =>
    ({ size = 13, style }: { size?: number; style?: Record<string, unknown> }) =>
      createElement("svg", {
        "data-testid": `icon-${name}`,
        width: size,
        height: size,
        style: { width: size, height: size, ...style },
      });
  return {
    ...actual,
    Cpu: icon("cpu"),
    MemoryStick: icon("memory"),
    HardDrive: icon("disk"),
    GitBranch: icon("branch"),
    CircleAlert: icon("attention"),
    CircleX: icon("failed"),
    Gauge: icon("gauge"),
  };
});
vi.mock("react-native-reanimated", async (original) => {
  const actual = await original<typeof import("react-native-reanimated")>();
  const React = await import("react");
  const { ScrollView, View } = await import("react-native");

  interface ShimSharedValue<T> {
    value: T;
    _listeners: Set<() => void>;
  }
  interface AnimatedStyleHandle {
    __animatedUpdater: () => Record<string, unknown>;
    __animatedDeps: unknown[];
  }

  function isAnimatedHandle(entry: unknown): entry is AnimatedStyleHandle {
    return typeof entry === "object" && entry !== null && "__animatedUpdater" in entry;
  }

  function isSharedValueLike(entry: unknown): entry is ShimSharedValue<unknown> {
    return typeof entry === "object" && entry !== null && "_listeners" in entry;
  }

  function flattenStyle(input: unknown, out: unknown[] = []): unknown[] {
    if (Array.isArray(input)) {
      for (const item of input) flattenStyle(item, out);
    } else if (input) {
      out.push(input);
    }
    return out;
  }

  function useSharedValue<T>(initial: T): ShimSharedValue<T> {
    const ref = React.useRef<ShimSharedValue<T> | null>(null);
    if (!ref.current) {
      let current = initial;
      const listeners = new Set<() => void>();
      ref.current = {
        _listeners: listeners,
        get value() {
          return current;
        },
        set value(next: T) {
          if (Object.is(current, next)) return;
          current = next;
          for (const listener of listeners) listener();
        },
      };
    }
    return ref.current;
  }

  function useAnimatedStyle(updater: () => Record<string, unknown>, deps: unknown[] = []) {
    return { __animatedUpdater: updater, __animatedDeps: deps };
  }

  const AnimatedView = React.forwardRef<HTMLElement, Record<string, unknown>>(
    ({ style, ...props }, forwardedRef) => {
      const hostRef = React.useRef<HTMLElement | null>(null);
      const flat = flattenStyle(style);
      const handles = flat.filter(isAnimatedHandle);
      const staticStyles = flat.filter((entry) => !isAnimatedHandle(entry));
      const resolvedStyle = [
        ...staticStyles,
        ...handles.map((handle) => handle.__animatedUpdater()),
      ];

      const setRefs = React.useCallback(
        (node: HTMLElement | null) => {
          hostRef.current = node;
          if (typeof forwardedRef === "function") forwardedRef(node);
          else if (forwardedRef) forwardedRef.current = node;
        },
        [forwardedRef],
      );

      React.useEffect(() => {
        const apply = () => {
          const node = hostRef.current;
          if (!node) return;
          for (const handle of handles) {
            const next = handle.__animatedUpdater();
            for (const [key, val] of Object.entries(next)) {
              node.style.setProperty(key, String(val));
            }
          }
        };
        apply();
        const unsubscribers: (() => void)[] = [];
        for (const handle of handles) {
          for (const dep of handle.__animatedDeps) {
            if (isSharedValueLike(dep)) {
              dep._listeners.add(apply);
              unsubscribers.push(() => dep._listeners.delete(apply));
            }
          }
        }
        return () => {
          for (const unsub of unsubscribers) unsub();
        };
      });

      return React.createElement(View as React.ElementType, {
        ...props,
        ref: setRefs,
        style: resolvedStyle,
      });
    },
  );

  return {
    ...actual,
    default: { ...actual.default, View: AnimatedView, ScrollView },
    useSharedValue,
    useAnimatedStyle,
    useAnimatedScrollHandler: (handler: unknown) => handler,
    Keyframe: class {
      duration() {
        return undefined;
      }
    },
  };
});

const ITEM_IDS = [
  "status-bar-host",
  "status-bar-cpu",
  "status-bar-memory",
  "status-bar-disk",
  "status-bar-branch",
  "status-bar-diff",
  "status-bar-context",
  "status-bar-tasks-running",
  "status-bar-tasks-attention",
  "status-bar-tasks-failed",
  "status-bar-usage",
];

function element(id: string) {
  const node = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (!node) throw new Error(`Missing ${id}`);
  return node;
}

function visibleItemBoxes() {
  return ITEM_IDS.flatMap((id) =>
    Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`), (node) => ({
      id,
      rect: node.getBoundingClientRect(),
    })),
  );
}

function assertNoOverlap() {
  const boxes = visibleItemBoxes();
  expect(boxes.length).toBeGreaterThanOrEqual(8);
  for (let index = 1; index < boxes.length; index += 1) {
    const prev = boxes[index - 1]!;
    const next = boxes[index]!;
    expect(
      prev.rect.right,
      `${prev.id} (${prev.rect.right}) overlapped ${next.id} (${next.rect.left})`,
    ).toBeLessThanOrEqual(next.rect.left + 0.5);
  }
}

function opacity(testID: string) {
  return Number.parseFloat(getComputedStyle(element(testID)).opacity);
}

it("shrinks the branch first and scrolls horizontally without overlapping items on narrow desktop columns", async () => {
  await page.viewport(1440, 200);
  await i18n.changeLanguage("zh-CN");
  state.items = { ...DEFAULT_STATUS_BAR_ITEMS };
  state.branch = "feat/switchyard-very-long-branch-name-for-desktop-status-bar-truncation";

  const container = document.createElement("div");
  container.style.cssText =
    "position:fixed;bottom:0;left:0;width:1400px;display:flex;flex-direction:column";
  document.body.append(container);
  const root = createRoot(container);

  try {
    flushSync(() => root.render(<StatusBar />));
    const scroller = () => element("status-bar-scroll");

    await expect.poll(() => scroller().clientWidth).toBeGreaterThan(1300);
    await expect.poll(() => scroller().scrollWidth - scroller().clientWidth).toBe(0);
    assertNoOverlap();
    const wideBranchWidth = element("status-bar-branch").getBoundingClientRect().width;
    const totalNaturalWidth =
      visibleItemBoxes().at(-1)!.rect.right - visibleItemBoxes()[0]!.rect.left;
    await expect.poll(() => opacity("status-bar-overflow-left")).toBe(0);
    await expect.poll(() => opacity("status-bar-overflow-right")).toBe(0);

    // Medium width (above 860px so density matches): the branch truncates before scrolling.
    const mediumWidth = Math.round(
      totalNaturalWidth - Math.min(80, Math.max(24, (wideBranchWidth - SHRINK_MIN_WIDTH) / 2)),
    );
    container.style.width = `${mediumWidth}px`;
    await expect.poll(() => scroller().clientWidth).toBeLessThan(mediumWidth);
    await expect
      .poll(() => element("status-bar-branch").getBoundingClientRect().width)
      .toBeLessThan(wideBranchWidth);
    expect(element("status-bar-branch").getBoundingClientRect().width).toBeGreaterThanOrEqual(
      SHRINK_MIN_WIDTH,
    );
    expect(
      element("status-bar-branch")
        .querySelector('[data-testid="icon-branch"]')!
        .getBoundingClientRect().width,
    ).toBe(13);
    assertNoOverlap();
    await expect.poll(() => scroller().scrollWidth - scroller().clientWidth).toBe(0);

    // Narrow 455px column matching a crowded desktop workspace with sidebar and explorer open.
    container.style.width = "455px";
    await expect.poll(() => scroller().clientWidth).toBeLessThan(455);
    await expect.poll(() => scroller().scrollWidth - scroller().clientWidth).toBeGreaterThan(0);
    expect(element("status-bar-branch").getBoundingClientRect().width).toBeGreaterThanOrEqual(
      SHRINK_MIN_WIDTH,
    );
    expect(
      element("status-bar-branch")
        .querySelector('[data-testid="icon-branch"]')!
        .getBoundingClientRect().width,
    ).toBe(13);
    assertNoOverlap();
    await expect.poll(() => opacity("status-bar-overflow-left")).toBe(0);
    await expect.poll(() => opacity("status-bar-overflow-right")).toBe(1);

    // Vertical mouse wheel scrolls the narrow bar horizontally and reveals the trailing usage items.
    const trailingUsage = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[data-testid="status-bar-usage"]')).at(
        -1,
      )!;
    const usageRightBeforeWheel = trailingUsage().getBoundingClientRect().right;
    const wheel = new WheelEvent("wheel", {
      deltaY: 160,
      deltaMode: WheelEvent.DOM_DELTA_PIXEL,
      cancelable: true,
    });
    scroller().dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
    await expect.poll(() => scroller().scrollLeft).toBeGreaterThan(0);
    await expect
      .poll(() => trailingUsage().getBoundingClientRect().right)
      .toBeLessThan(usageRightBeforeWheel);
    await expect.poll(() => opacity("status-bar-overflow-left")).toBeGreaterThan(0);
    assertNoOverlap();

    // Widening back removes overflow and clears both edge shades.
    container.style.width = "1400px";
    await expect.poll(() => scroller().scrollWidth - scroller().clientWidth).toBe(0);
    await expect.poll(() => opacity("status-bar-overflow-left")).toBe(0);
    await expect.poll(() => opacity("status-bar-overflow-right")).toBe(0);
    assertNoOverlap();
  } finally {
    flushSync(() => root.unmount());
    container.remove();
  }
});

it("keeps short branch names readable without needlessly truncating or overlapping", async () => {
  await i18n.changeLanguage("zh-CN");
  state.items = { ...DEFAULT_STATUS_BAR_ITEMS };
  state.branch = "main";

  const container = document.createElement("div");
  container.style.cssText =
    "position:fixed;bottom:0;left:0;width:455px;display:flex;flex-direction:column";
  document.body.append(container);
  const root = createRoot(container);

  try {
    flushSync(() => root.render(<StatusBar />));
    const scroller = () => element("status-bar-scroll");

    await expect.poll(() => scroller().scrollWidth - scroller().clientWidth).toBeGreaterThan(0);
    assertNoOverlap();
    const branchValue = element("status-bar-branch").textContent;
    expect(branchValue).toBe("main");
  } finally {
    flushSync(() => root.unmount());
    container.remove();
  }
});
