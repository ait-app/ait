import React, { act, useState } from "react";
import { View } from "react-native";
import { createRoot, type Root } from "react-dom/client";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { i18n } from "@/i18n/i18next";
import { darkTheme } from "@/styles/theme";
import {
  AssistantMessage,
  MessageOuterSpacingProvider,
  Notification,
  OrchestrationHandoffGroupView,
  UserMessage,
} from "@/components/message";
import { ModelBrowser, useModelBrowser } from "@/components/model-browser";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";
import type { NotificationItem } from "@/types/stream";

vi.mock("@/components/rewind/use-rewind-agent-mutation", () => ({
  useRewindAgentMutation: () => ({ rewindAgent: vi.fn(), isPending: false }),
}));
vi.mock("expo-router", () => {
  const router = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };
  return {
    router,
    useRouter: () => router,
    usePathname: () => "/",
    useLocalSearchParams: () => ({}),
  };
});
vi.mock("@react-native-masked-view/masked-view", () => ({
  default: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock("lucide-react-native", async (importOriginal) => {
  const original = await importOriginal<typeof import("lucide-react-native")>();
  const icon =
    (path: string) =>
    ({ size = 14, color = "currentColor" }: { size?: number; color?: string }) => (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ display: "block", flexShrink: 0 }}
      >
        <path d={path} />
      </svg>
    );
  const fallback = icon("M12 12h.01");
  return {
    ...original,
    ArrowLeftRight: icon("M8 3 4 7l4 4M4 7h16M16 21l4-4-4-4M20 17H4"),
    ChevronRight: icon("m9 18 6-6-6-6"),
    Check: icon("M20 6 9 17l-5-5"),
    AlertTriangle: fallback,
    CheckSquare: fallback,
    CircleDot: fallback,
    Copy: fallback,
    FileSymlink: fallback,
    Info: fallback,
    MicVocal: fallback,
    Pencil: fallback,
    Plus: fallback,
    Scissors: fallback,
    Search: icon("m21 21-4.3-4.3M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z"),
    Settings: fallback,
    Sparkles: fallback,
    TriangleAlertIcon: fallback,
    XCircle: fallback,
    Wrench: fallback,
    Brain: fallback,
    Eye: fallback,
    SquareTerminal: fallback,
    Bot: fallback,
  };
});
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => false,
}));
vi.mock("@/components/provider-icons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/provider-icons")>()),
  getProviderIcon: () =>
    function MockProviderIcon({ size, color }: { size: number; color: string }) {
      return (
        <span
          style={{
            display: "inline-block",
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: color,
            opacity: 0.35,
          }}
        />
      );
    },
}));
vi.mock("react-native-unistyles", async (importOriginal) => {
  const original = await importOriginal<typeof import("react-native-unistyles")>();
  const { darkTheme: theme } = await import("@/styles/theme");
  const rt = { themeName: "dark", colorScheme: "dark" };
  return {
    ...original,
    StyleSheet: {
      ...original.StyleSheet,
      absoluteFillObject: {
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
      },
      create: (factory: unknown) => (typeof factory === "function" ? factory(theme, rt) : factory),
    },
    useUnistyles: () => ({ theme, rt }),
    withUnistyles: (
      Component: React.ComponentType<Record<string, unknown>>,
      mapper?: (t: typeof theme, runtime: typeof rt) => Record<string, unknown>,
    ) =>
      React.forwardRef(function DarkThemedWrapper(
        {
          uniProps,
          ...rest
        }: {
          uniProps?: (t: typeof theme, runtime: typeof rt) => Record<string, unknown>;
          [key: string]: unknown;
        },
        ref: React.ForwardedRef<unknown>,
      ) {
        const mapped = mapper ? mapper(theme, rt) : {};
        const extra = typeof uniProps === "function" ? uniProps(theme, rt) : {};
        return React.createElement(Component, { ...mapped, ...rest, ...extra, ref });
      }),
  };
});

const SCREENSHOT_DIR = ".vitest-screenshots";

const SYNTHETIC_HANDOFFS: NotificationItem[] = Array.from({ length: 18 }, (_, i) => ({
  kind: "notification",
  sourceType: "notification",
  id: `handoff-${i + 1}`,
  turnId: "turn-1",
  timestamp: new Date(1_700_000_000_000 + i * 1000),
  level: "info",
  message: i % 2 === 0 ? "Switched to execution" : "Returned to planning",
  metadata: {
    orchestrationExecutionId: `exec-${i + 1}`,
    role: i % 2 === 0 ? "executor" : "planner",
    model: {
      id: i % 2 === 0 ? "gemini-4-hydrogen" : "gemini-4-neon",
      label: i % 2 === 0 ? "Gemini 4 Hydrogen (Orchestrator)" : "Orchestrator (Neon)",
    },
  },
}));

const SYNTHETIC_PROVIDERS: ProviderSelectorProvider[] = [
  {
    id: "antigravity",
    label: "Antigravity",
    modelSelection: {
      kind: "models",
      rows: [
        {
          favoriteKey: "antigravity:gemini-pro-orchestrator-neon",
          provider: "antigravity",
          providerLabel: "Antigravity",
          modelId: "gemini-pro-orchestrator-neon",
          modelLabel: "Orchestrator (Neon)",
        },
        {
          favoriteKey: "antigravity:gemini-4-neon",
          provider: "antigravity",
          providerLabel: "Antigravity",
          modelId: "gemini-4-neon",
          modelLabel: "Gemini 4 Neon",
        },
        {
          favoriteKey: "antigravity:gemini-4-hydrogen",
          provider: "antigravity",
          providerLabel: "Antigravity",
          modelId: "gemini-4-hydrogen",
          modelLabel: "Gemini 4 Hydrogen",
        },
      ],
    },
  },
];

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderPreview(preview: React.ReactNode) {
  root!.render(<QueryClientProvider client={queryClient}>{preview}</QueryClientProvider>);
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("zh-CN");
  document.body.style.margin = "0";
  document.body.style.backgroundColor = darkTheme.colors.surface0;
  document.body.style.color = darkTheme.colors.foreground;
  document.body.style.fontFamily =
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  queryClient.clear();
});

function TimelinePreview() {
  const [expanded, setExpanded] = useState(false);
  return (
    <View
      testID="orchestration-timeline-preview"
      style={{
        width: 760,
        padding: 24,
        backgroundColor: darkTheme.colors.surface0,
        gap: 6,
      }}
    >
      <MessageOuterSpacingProvider disableOuterSpacing>
        <UserMessage message="请检查任务调度并运行最小回归测试。" timestamp={1_700_000_000_000} />
        <OrchestrationHandoffGroupView
          groupId={SYNTHETIC_HANDOFFS[0]!.id}
          items={SYNTHETIC_HANDOFFS}
          expanded={expanded}
          onExpandedChange={(_, next) => setExpanded(next)}
        />
        <AssistantMessage
          occurrenceKey="preview-assistant-1"
          message={
            "已完成调度边界排查与最小回归验证：\n\n- 合并连续阶段交接，避免刷屏遮挡任务正文\n- 保持底层时间线原始事实与顺序不变\n- 全部定向单测通过"
          }
          phase="complete"
        />
        <Notification
          level="info"
          message="Switched to execution"
          metadata={{
            orchestrationExecutionId: "exec-19",
            role: "executor",
            model: {
              id: "gemini-4-hydrogen",
              label: "Gemini 4 Hydrogen (Orchestrator)",
            },
          }}
        />
      </MessageOuterSpacingProvider>
    </View>
  );
}

function ModelMenuPreview() {
  const state = useModelBrowser({
    providers: SYNTHETIC_PROVIDERS,
    selectedProvider: "antigravity",
    selectedModel: "gemini-pro-orchestrator-neon",
    isLoading: false,
    autoFocusSearch: false,
  });
  return (
    <View
      testID="orchestration-model-menu-preview"
      style={{
        width: 360,
        backgroundColor: darkTheme.colors.surface1,
        borderWidth: 1,
        borderColor: darkTheme.colors.border,
        borderRadius: 12,
        paddingVertical: 6,
        overflow: "hidden",
      }}
    >
      <ModelBrowser
        state={{
          ...state,
          view: {
            kind: "provider",
            providerId: "antigravity",
            providerLabel: "Antigravity",
          },
        }}
        onSelect={() => {}}
        orchestrationConfig={{
          planner: {
            id: "gemini-4-neon",
            label: "Orchestrator (Neon)",
          },
          executor: {
            id: "gemini-4-hydrogen",
            label: "Gemini 4 Hydrogen (Orchestrator)",
          },
          access: "readonly",
        }}
      />
    </View>
  );
}

it("renders compact collapsed/expanded 18-handoff timeline and clean readonly model menu", async () => {
  await page.viewport(900, 1120);

  await act(async () => {
    renderPreview(<TimelinePreview />);
  });

  const groupButton = page.getByTestId("orchestration-handoff-group").getByRole("button");
  await expect.element(groupButton).toBeVisible();
  await expect
    .element(page.getByText("阶段切换（18 次）· 回到规划 · Orchestrator (Neon)"))
    .toBeVisible();
  await expect.element(page.getByText("已完成调度边界排查与最小回归验证：")).toBeVisible();
  await page.getByTestId("orchestration-timeline-preview").screenshot({
    path: `${SCREENSHOT_DIR}/orchestration-timeline-collapsed.png`,
  });

  await userEvent.click(groupButton);
  await expect.element(page.getByTestId("orchestration-handoff-group-items")).toBeVisible();
  await page.getByTestId("orchestration-timeline-preview").screenshot({
    path: `${SCREENSHOT_DIR}/orchestration-timeline-expanded.png`,
  });

  // Render the real ModelBrowser with readonly Orchestrator roles.
  await act(async () => {
    renderPreview(<ModelMenuPreview />);
  });
  await expect.element(page.getByTestId("model-selector-orchestration-config")).toBeVisible();
  await expect.element(page.getByText("编排角色")).toBeVisible();
  await expect.element(page.getByTestId("model-selector-orchestration-planner")).toBeVisible();
  await expect.element(page.getByTestId("model-selector-orchestration-executor")).toBeVisible();
  await page.getByTestId("orchestration-model-menu-preview").screenshot({
    path: `${SCREENSHOT_DIR}/orchestration-model-menu.png`,
  });
});
