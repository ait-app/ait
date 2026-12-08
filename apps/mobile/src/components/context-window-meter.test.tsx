/** @vitest-environment jsdom */
import { Profiler, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import "@/i18n/i18next";
import { ContextWindowDetails } from "@/components/context-window-details";
import { ContextWindowMeter } from "@/components/context-window-meter";
import { formatTokenCount } from "@/components/context-window-meter.utils";
import { useSessionStore, type Agent } from "@/stores/session-store";

const mocks = vi.hoisted(() => ({
  compact: false,
  reportsUsage: false,
  sheetVisible: false,
  usage: null as null | Record<string, unknown>,
  exportProps: null as null | Record<string, unknown>,
}));

vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => mocks.compact,
}));
vi.mock("@/usage", () => ({
  useHostReportsUsage: () => mocks.reportsUsage,
  AgentUsage: (props: Record<string, unknown>) => {
    mocks.usage = props;
    return <div data-testid="agent-usage" />;
  },
}));
vi.mock("@/components/timeline-export", () => ({
  TimelineExport: (props: Record<string, unknown>) => {
    mocks.exportProps = props;
    return <div data-testid="timeline-export" />;
  },
}));
// The ring is drawn with SVG; the shared stub draws nothing, so these keep the attributes.
vi.mock("react-native-svg", () => ({
  default: ({ children, width }: { children: ReactNode; width: number }) => (
    <svg data-testid="ring" width={width}>
      {children}
    </svg>
  ),
  Circle: ({
    stroke,
    strokeDasharray,
    strokeDashoffset,
  }: {
    stroke: string;
    strokeDasharray?: number;
    strokeDashoffset?: number;
  }) => (
    <circle stroke={stroke} data-dasharray={strokeDasharray} data-dashoffset={strokeDashoffset} />
  ),
}));
vi.mock("@/components/ui/hover-card", () => ({
  HoverCard: ({ children }: { children: ReactNode }) => children,
  HoverCardTrigger: ({ children }: { children: ReactNode }) => children,
  HoverCardContent: ({
    children,
    testID,
    accessibilityLabel,
    style,
  }: {
    children: ReactNode;
    testID: string;
    accessibilityLabel: string;
    style: unknown;
  }) => {
    const width = [style]
      .flat()
      .find((part) => part && typeof part === "object" && "width" in part);
    return (
      <div
        role="dialog"
        aria-label={accessibilityLabel}
        data-testid={testID}
        data-width={(width as { width?: number } | undefined)?.width ?? ""}
      >
        {children}
      </div>
    );
  },
}));
// The native sheet presents its content only while it is open.
vi.mock("@/components/ui/isolated-bottom-sheet-modal", () => ({
  useIsolatedBottomSheetVisibility: ({
    visible,
    onClose,
  }: {
    visible: boolean;
    onClose: () => void;
  }) => {
    mocks.sheetVisible = visible;
    return {
      sheetRef: { current: null },
      handleSheetChange: () => {},
      handleSheetDismiss: onClose,
    };
  },
  IsolatedBottomSheetModal: ({
    children,
    onDismiss,
  }: {
    children: ReactNode;
    onDismiss: () => void;
  }) =>
    mocks.sheetVisible ? (
      <div data-testid="context-window-sheet">
        <button onClick={onDismiss}>swipe down</button>
        {children}
      </div>
    ) : null,
}));

function renderMeter(props: Partial<Parameters<typeof ContextWindowMeter>[0]> = {}) {
  return render(
    <ContextWindowMeter
      serverId="host-1"
      agentId="agent-1"
      maxTokens={200_000}
      usedTokens={50_000}
      {...props}
    />,
  );
}

function circles(): SVGCircleElement[] {
  return Array.from(screen.getByTestId("ring").querySelectorAll("circle"));
}

/** Share of the ring that is drawn, from the progress circle's dash. */
function drawnShare(): number {
  const progress = circles()[1];
  const length = Number(progress?.dataset.dasharray);
  return (length - Number(progress?.dataset.dashoffset)) / length;
}

function hexToRgb(hex: string): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
}

/** jsdom lays nothing out: report a viewport width the way a browser resize would. */
function setWindowWidth(width: number) {
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(width);
  window.dispatchEvent(new Event("resize"));
}

beforeEach(() => {
  mocks.compact = false;
  mocks.reportsUsage = false;
  mocks.sheetVisible = false;
  mocks.usage = null;
  mocks.exportProps = null;
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession("host-1");
  vi.restoreAllMocks();
  window.dispatchEvent(new Event("resize"));
});

it("keeps context details stable with an existing agent and unrelated store updates", () => {
  useSessionStore.getState().initializeSession("host-1", { isConnected: true } as DaemonClient);
  const agent: Agent = {
    serverId: "host-1",
    id: "agent-1",
    provider: "claude",
    model: "sonnet",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastActivityAt: new Date(0),
    lastUserMessageAt: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: null,
    cwd: "/repo",
    parentAgentId: null,
    labels: {},
  };
  useSessionStore.setState((state) => ({
    sessions: {
      ...state.sessions,
      "host-1": { ...state.sessions["host-1"]!, agents: new Map([[agent.id, agent]]) },
    },
  }));
  const committed = vi.fn();
  render(
    <Profiler id="context-details" onRender={committed}>
      <ContextWindowDetails
        serverId="host-1"
        agentId="agent-1"
        context={null}
        sessionCost={null}
        showTitle
        refreshable
      />
    </Profiler>,
  );
  expect(committed).toHaveBeenCalledTimes(1);
  act(() => {
    useSessionStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        "host-1": { ...state.sessions["host-1"]!, agentDetails: new Map() },
      },
    }));
  });
  expect(committed).toHaveBeenCalledTimes(1);
  expect(screen.getByText("No context usage yet")).toBeTruthy();
  act(() => {
    useSessionStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        "host-1": {
          ...state.sessions["host-1"]!,
          agents: new Map([
            [
              agent.id,
              { ...agent, provider: "antigravity", model: "gemini-pro-orchestrator-neon" },
            ],
          ]),
        },
      },
    }));
  });
  expect(committed).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Phase unknown")).toBeTruthy();
});

describe("token count formatting", () => {
  it.each([
    [0, "0"],
    [999.4, "999"],
    [1_000, "1k"],
    [1_499, "1k"],
    [199_600, "200k"],
    [1_000_000, "1m"],
    [2_600_000, "3m"],
  ])("formats %d as %s", (value, text) => {
    expect(formatTokenCount(value)).toBe(text);
  });
});

describe("context window meter on desktop", () => {
  it("describes how full the window is and what the session has cost", () => {
    renderMeter({ totalCostUsd: 1.239 });
    const meter = screen.getByTestId("context-window-meter");
    expect(meter.getAttribute("aria-label")).toBe("Context window 25% used");
    expect(meter.textContent).toBe("Context 25%");
    expect(screen.queryByTestId("ring")).toBeNull();
    const details = screen.getByTestId("context-window-details");
    expect(details.getAttribute("aria-label")).toBe("Context window");
    expect(details.textContent).toBe("Context window25% used50k / 200k tokensSession cost $1.24");
    expect(mocks.usage).toEqual({ serverId: "host-1", agentId: "agent-1", refreshable: true });
    expect(mocks.exportProps).toEqual({ serverId: "host-1", agentId: "agent-1" });
  });

  it.each([
    [69, "Context 69%", ""],
    [70, "Context 70%", "#d97706"],
    [90, "Context 90%", "#d97706"],
    [91, "Context 91%", "#b91c1c"],
    [250, "Context 250%", "#b91c1c"],
  ])("labels %d%% usage as text, coloured past the ring's thresholds", (used, text, colour) => {
    renderMeter({ maxTokens: 100, usedTokens: used });
    const label = screen.getByTestId("context-window-meter").querySelector("div")!;
    expect(label.textContent).toBe(text);
    if (colour) {
      expect(label.style.color).toBe(hexToRgb(colour));
    } else {
      expect(label.style.color).not.toBe(hexToRgb("#d97706"));
    }
  });

  it.each([
    [null, 10],
    [100, null],
    [0, 10],
    [Number.NaN, 10],
    [100, -1],
  ])("shows no usage for max=%s used=%s", (maxTokens, usedTokens) => {
    renderMeter({ maxTokens, usedTokens });
    expect(screen.getByTestId("context-window-meter").textContent).toBe("Context");
    expect(screen.getByTestId("context-window-meter").getAttribute("aria-label")).toBe(
      "View account usage",
    );
    expect(screen.getByTestId("context-window-details").textContent).toBe(
      "Context windowNo context usage yet",
    );
  });

  it.each([
    [0.004, "Session cost $0.0040"],
    [12, "Session cost $12.00"],
  ])("formats a session cost of %d", (totalCostUsd, text) => {
    renderMeter({ totalCostUsd });
    expect(screen.getByTestId("context-window-details").textContent).toContain(text);
  });

  it.each([0, -1, Number.POSITIVE_INFINITY, null, undefined])(
    "omits a session cost of %s",
    (totalCostUsd) => {
      renderMeter({ totalCostUsd });
      expect(screen.getByTestId("context-window-details").textContent).not.toContain(
        "Session cost",
      );
    },
  );

  it("widens the popover for hosts that report account usage, within the window", () => {
    setWindowWidth(1280);
    renderMeter();
    expect(screen.getByTestId("context-window-details").dataset.width).toBe("");
    cleanup();
    mocks.reportsUsage = true;
    renderMeter();
    expect(screen.getByTestId("context-window-details").dataset.width).toBe("300");
    cleanup();
    setWindowWidth(260);
    renderMeter();
    expect(screen.getByTestId("context-window-details").dataset.width).toBe("236");
  });
});

describe("context window meter on compact screens", () => {
  beforeEach(() => {
    mocks.compact = true;
  });

  it("opens the details in a sheet on press and closes it from the header", () => {
    renderMeter({ totalCostUsd: 2 });
    const meter = screen.getByTestId("context-window-meter");
    expect(meter.getAttribute("role")).toBe("button");
    expect(meter.getAttribute("aria-label")).toBe("Context window 25% used");
    expect(screen.queryByTestId("context-window-sheet")).toBeNull();

    fireEvent.click(meter);
    const sheet = screen.getByRole("dialog");
    expect(sheet.getAttribute("aria-label")).toBe("Context window");
    // The sheet header carries the title, so the details do not repeat it.
    expect(sheet.textContent).toBe("Context window25% used50k / 200k tokensSession cost $2.00");
    expect(mocks.usage).toMatchObject({ refreshable: true });

    fireEvent.click(screen.getByLabelText("Close"));
    expect(screen.queryByTestId("context-window-sheet")).toBeNull();
  });

  it.each([
    [69, "#666666"],
    [70, "#f59e0b"],
    [90, "#f59e0b"],
    [91, "#dc2626"],
  ])("colours the ring by how close to full it is (%d%%)", (percentage, colour) => {
    renderMeter({ maxTokens: 100, usedTokens: percentage });
    const [track, progress] = circles();
    expect(track?.getAttribute("stroke")).toBe("#e4e4e7");
    expect(progress?.getAttribute("stroke")).toBe(colour);
  });

  it("draws a full ring, not more, when usage exceeds the window", () => {
    renderMeter({ maxTokens: 100, usedTokens: 250 });
    expect(drawnShare()).toBe(1);
    expect(screen.getByTestId("context-window-meter").getAttribute("aria-label")).toBe(
      "Context window 250% used",
    );
  });

  it("draws only the track without usage", () => {
    renderMeter({ maxTokens: null, usedTokens: 10 });
    expect(circles()).toHaveLength(1);
  });

  it("sizes the ring to the toolbar glyph when asked", () => {
    renderMeter();
    expect(screen.getByTestId("ring").getAttribute("width")).toBe("14");
    cleanup();
    renderMeter({ glyphSize: 16 });
    expect(screen.getByTestId("ring").getAttribute("width")).toBe("16");
  });
  it("closes when the sheet is dismissed by gesture", () => {
    renderMeter({ maxTokens: null });
    fireEvent.click(screen.getByTestId("context-window-meter"));
    expect(screen.getByRole("dialog").textContent).toBe("Context windowNo context usage yet");
    fireEvent.click(screen.getByText("swipe down"));
    expect(screen.queryByTestId("context-window-sheet")).toBeNull();
  });
});
