import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { DEFAULT_CONTENT_MAX_WIDTH } from "@/styles/theme";
import type { StreamItem } from "@/types/stream";
import type { StreamRenderSegments } from "./model";
import { createStreamPresentation } from "./presentation";
import type { StreamSegmentRenderers, StreamViewportHandle } from "./strategy";
import { createWebStreamStrategy } from "./strategy-web";

const PAGE_SIZE = 40;
const TURN_COUNT = 5;
const VIEWPORT_HEIGHT = 600;
const HISTORY_START_THRESHOLD = 96;
const ROW_HEIGHT = { user_message: 60, tool_call: 40, assistant_message: 900 };
const LONG_PROMPT_HEIGHT = 260;
const timestamp = new Date("2026-04-20T00:00:00.000Z");

// A turn fills one page: a prompt, a run of tool calls, an answer.
function turn(index: number): StreamItem[] {
  return [
    { kind: "user_message", id: `prompt-${index}`, text: `Prompt ${index}`, timestamp },
    ...Array.from({ length: PAGE_SIZE - 2 }, (_, call): StreamItem => {
      const id = `call-${index}-${call}`;
      return {
        kind: "tool_call",
        id,
        timestamp,
        payload: {
          source: "orchestrator",
          data: { toolCallId: id, toolName: "Shell", arguments: "pwd", status: "completed" },
        },
      };
    }),
    { kind: "assistant_message", id: `answer-${index}`, text: `Answer ${index}`, timestamp },
  ];
}
const TIMELINE = Array.from({ length: TURN_COUNT }, (_, index) => turn(index)).flat();

const noop = () => {};
const neverLoads = () => false;
function renderRow(item: StreamItem) {
  const isLongPrompt = item.kind === "user_message" && item.text.startsWith("Long");
  const height = isLongPrompt
    ? LONG_PROMPT_HEIGHT
    : ROW_HEIGHT[item.kind as keyof typeof ROW_HEIGHT];
  return <div style={{ height }}>{item.id}</div>;
}
const RENDERERS: StreamSegmentRenderers = {
  renderHistoryVirtualizedRow: renderRow,
  renderHistoryMountedRow: renderRow,
  renderLiveHeadRow: renderRow,
  renderLiveAuxiliary: () => null,
};

interface Paging {
  onNearHistoryStart: () => boolean;
  isLoadingOlderHistory: boolean;
  hasOlderHistory: boolean;
  olderHistoryProgressKey: string | null;
}
const NO_PAGING: Paging = {
  onNearHistoryStart: neverLoads,
  isLoadingOlderHistory: false,
  hasOlderHistory: false,
  olderHistoryProgressKey: null,
};

function Viewport({ segments, paging }: { segments: StreamRenderSegments; paging: Paging }) {
  const strategy = useMemo(() => createWebStreamStrategy({ isMobileBreakpoint: false }), []);
  const viewportRef = useRef<StreamViewportHandle | null>(null);
  const boundary = useMemo(
    () => ({
      hasVirtualizedHistory: segments.historyVirtualized.length > 0,
      hasMountedHistory: segments.historyMounted.length > 0,
      hasLiveHead: segments.liveHead.length > 0,
    }),
    [segments],
  );
  return (
    <div style={{ display: "flex", flexDirection: "column", height: VIEWPORT_HEIGHT }}>
      {strategy.render({
        agentId: "agent",
        segments,
        boundary,
        renderers: RENDERERS,
        listEmptyComponent: null,
        viewportRef,
        routeBottomAnchorRequest: null,
        isAuthoritativeHistoryReady: true,
        onNearBottomChange: noop,
        ...paging,
        listStyle: null,
        baseListContentContainerStyle: null,
        contentMaxWidth: DEFAULT_CONTENT_MAX_WIDTH,
      })}
    </div>
  );
}

// The daemon side of older-history paging: the viewport asks, the test answers.
interface OlderHistory {
  requestedPages: number;
  deliverPage: (() => void) | null;
}

function PagedTimeline({ loadedFrom, history }: { loadedFrom: number; history: OlderHistory }) {
  const [start, setStart] = useState(loadedFrom);
  const [isLoading, setIsLoading] = useState(false);
  const presentStream = useMemo(createStreamPresentation, []);
  const rows = useMemo(
    () =>
      presentStream({
        tail: TIMELINE.slice(start),
        head: [],
        level: "overview",
        isTurnActive: false,
      }).tail,
    [presentStream, start],
  );
  const segments = useMemo(
    () => ({ historyVirtualized: rows, historyMounted: [], liveHead: [] }),
    [rows],
  );
  const loadOlder = useCallback(() => {
    history.requestedPages += 1;
    setIsLoading(true);
    history.deliverPage = () => {
      history.deliverPage = null;
      setStart((current) => Math.max(0, current - PAGE_SIZE));
      setIsLoading(false);
    };
    return true;
  }, [history]);
  const paging = useMemo(
    () => ({
      onNearHistoryStart: loadOlder,
      isLoadingOlderHistory: isLoading,
      hasOlderHistory: start > 0,
      olderHistoryProgressKey: `epoch:${start}`,
    }),
    [isLoading, loadOlder, start],
  );
  return <Viewport segments={segments} paging={paging} />;
}

// A turn in progress: its prompt is history, its answers are still the live head.
interface LiveTurn {
  lengthenPrompt: (() => void) | null;
}

function LiveTimeline({ turn: liveTurn }: { turn: LiveTurn }) {
  const [promptText, setPromptText] = useState("Prompt");
  liveTurn.lengthenPrompt = () => setPromptText("Long prompt");
  const segments = useMemo(
    (): StreamRenderSegments => ({
      historyVirtualized: [],
      historyMounted: [{ kind: "user_message", id: "prompt", text: promptText, timestamp }],
      liveHead: [
        { kind: "assistant_message", id: "live-answer-0", text: "Answer", timestamp },
        { kind: "assistant_message", id: "live-answer-1", text: "Answer", timestamp },
      ],
    }),
    [promptText],
  );
  return <Viewport segments={segments} paging={NO_PAGING} />;
}

let root: Root | null = null;
afterEach(() => {
  root?.unmount();
  root = null;
  document.body.replaceChildren();
});

async function mountAtBottom(timeline: ReactNode) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  root.render(timeline);
  const findScroller = () => host.querySelector<HTMLElement>('[data-testid="agent-chat-scroll"]');
  await expect.poll(findScroller).not.toBeNull();
  const scroller = findScroller()!;
  await expect.poll(() => scroller.scrollTop).toBeGreaterThan(VIEWPORT_HEIGHT);
  await expect
    .poll(() => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop)
    .toBe(0);
  return {
    scroller,
    spinner: () => host.querySelector('[data-testid="load-older-history-spinner"]'),
    row: (messageId: string) => host.querySelector(`[data-message-id="${messageId}"]`),
    viewportOffset(messageId: string) {
      const row = this.row(messageId);
      return row && row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    },
    // The user turns the wheel up and stops at this offset.
    userScrollsUpTo(scrollTop: number) {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -4000, bubbles: true }));
      scroller.scrollTop = scrollTop;
      scroller.dispatchEvent(new Event("scroll"));
    },
  };
}

it("loads one older page per scroll to the top when the page extends the first loaded tool-call run", async () => {
  const history: OlderHistory = { requestedPages: 0, deliverPage: null };
  // The loaded history starts halfway through a turn's run of tool calls.
  const view = await mountAtBottom(
    <PagedTimeline loadedFrom={TIMELINE.length - 2.5 * PAGE_SIZE} history={history} />,
  );
  const firstLoadedRun = `call-${TURN_COUNT - 3}-${PAGE_SIZE / 2 - 1}`;
  const firstLoadedAnswer = `answer-${TURN_COUNT - 3}`;

  view.userScrollsUpTo(0);
  await expect.poll(view.spinner).not.toBeNull();
  expect(history.requestedPages).toBe(1);
  await expect.poll(() => view.row(firstLoadedRun)).not.toBeNull();
  await expect.poll(() => view.row(firstLoadedAnswer)).not.toBeNull();
  const answerOffset = view.viewportOffset(firstLoadedAnswer);

  history.deliverPage!();
  // Paging is over once the spinner leaves, unless the viewport asked for another page.
  await expect.poll(() => history.requestedPages > 1 || view.spinner() === null).toBe(true);

  expect.soft(history.requestedPages).toBe(1);
  // The page moved the run's earlier calls into its row, which renamed the row.
  expect.soft(view.row(firstLoadedRun)).toBeNull();
  expect.soft(view.viewportOffset(firstLoadedAnswer)).toBe(answerOffset);
  expect.soft(view.scroller.scrollTop).toBeGreaterThan(HISTORY_START_THRESHOLD);
});

it("keeps a reader on a live row in place when a row above it grows", async () => {
  const liveTurn: LiveTurn = { lengthenPrompt: null };
  const view = await mountAtBottom(<LiveTimeline turn={liveTurn} />);
  view.userScrollsUpTo(VIEWPORT_HEIGHT);
  const answerOffset = view.viewportOffset("live-answer-0");
  expect(answerOffset).toBeLessThan(0);

  liveTurn.lengthenPrompt!();
  await expect
    .poll(() => view.row("prompt")?.getBoundingClientRect().height)
    .toBe(LONG_PROMPT_HEIGHT);

  await expect.poll(() => view.viewportOffset("live-answer-0")).toBe(answerOffset);
});
