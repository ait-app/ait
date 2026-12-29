/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RetainedPanelActiveContext } from "@/hooks/use-retained-panel-active";
import type { StreamItem } from "@/types/stream";
import { createStreamStrategy } from "./strategy";
import { CompletedTurnFooterRow, TurnFooter } from "./turn-footer";

interface FooterProps {
  getContent: () => string;
  completedAt?: Date;
  durationMs?: number;
  onFork?: (target: string) => unknown;
}

const captured = vi.hoisted(() => ({
  footer: null as unknown,
  elapsed: null as unknown,
}));

vi.mock("@/components/message", () => ({
  STREAM_METADATA_FONT_SIZE: 12,
  AssistantTurnFooter: (props: unknown) => {
    captured.footer = props;
    return <div data-testid="assistant-turn-footer" />;
  },
  LiveElapsed: (props: { testID: string }) => {
    captured.elapsed = props;
    return <div data-testid={props.testID} />;
  },
}));
vi.mock("@/components/assistant-fork-menu", () => ({
  AssistantForkMenu: () => <div data-testid="fork-menu" />,
}));
vi.mock("@/components/synced-loader", () => ({ SyncedLoader: () => null }));

// Oldest-first, like the web transcript: a response is read back towards its prompt.
const strategy = createStreamStrategy({
  render: () => null,
  orderTailReverse: false,
  orderHeadReverse: false,
  assistantTurnTraversalStep: -1,
  historyLiveBoundaryEdge: "last",
  liveHeadHistoryBoundaryEdge: "first",
  frameChildOrder: "content-then-footer",
  flatListInverted: false,
  bottomAnchorTransportBehavior: { verificationDelayFrames: 0, verificationRetryMode: "rescroll" },
  isNearBottom: () => true,
});

const at = (second: number) => new Date(Date.UTC(2026, 3, 20, 0, 0, second));

function assistant(id: string, text: string, extra: Partial<StreamItem> = {}): StreamItem {
  return {
    kind: "assistant_message",
    id,
    text,
    timestamp: at(2),
    turnId: "turn-1",
    ...extra,
  } as StreamItem;
}

const prompt: StreamItem = {
  kind: "user_message",
  id: "u1",
  text: "Prompt",
  timestamp: at(1),
  turnId: "turn-1",
};

function footer(): FooterProps {
  return captured.footer as FooterProps;
}

afterEach(() => {
  cleanup();
  captured.footer = null;
  captured.elapsed = null;
});

describe("TurnFooter", () => {
  it("renders nothing for an idle stream with no completed response to stand under", () => {
    const { container } = render(
      <TurnFooter
        isRunning={false}
        inFlightTurnStartedAt={null}
        host={null}
        strategy={strategy}
        supportsTimelineCursor={false}
      />,
    );

    expect(container.childElementCount).toBe(0);
  });

  it("shows the working indicator with elapsed time, paused while its panel is hidden", () => {
    const startedAt = at(30);
    render(
      <RetainedPanelActiveContext.Provider value={false}>
        <TurnFooter
          isRunning
          inFlightTurnStartedAt={startedAt}
          host={null}
          strategy={strategy}
          supportsTimelineCursor={false}
        />
      </RetainedPanelActiveContext.Provider>,
    );

    expect(screen.getByTestId("turn-working-indicator")).toBeTruthy();
    expect(captured.elapsed).toMatchObject({ startedAt, active: false });
    // Without a fork handler there is no fork action beside the loader.
    expect(screen.queryByTestId("fork-menu")).toBeNull();
  });

  it("omits the elapsed time until the turn's start is known", () => {
    render(
      <TurnFooter
        isRunning
        inFlightTurnStartedAt={null}
        host={null}
        strategy={strategy}
        supportsTimelineCursor={false}
        onForkInFlightTurn={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("turn-working-elapsed")).toBeNull();
    expect(screen.getByTestId("fork-menu")).toBeTruthy();
  });

  it("renders a waiting status label while the turn is open on background tasks", () => {
    render(
      <TurnFooter
        isRunning
        inFlightTurnStartedAt={at(30)}
        waitingStatusLabel="Waiting on 60m timer"
        host={null}
        strategy={strategy}
        supportsTimelineCursor={false}
      />,
    );

    expect(screen.getByTestId("turn-working-waiting-status").textContent).toBe(
      "Waiting on 60m timer",
    );
  });

  it("stands the completed footer under the latest response once the turn is over", () => {
    render(
      <TurnFooter
        isRunning={false}
        inFlightTurnStartedAt={null}
        host={{ itemId: "a1", items: [prompt, assistant("a1", "Done")], startIndex: 1 }}
        strategy={strategy}
        supportsTimelineCursor={false}
      />,
    );

    expect(screen.queryByTestId("turn-working-indicator")).toBeNull();
    expect(footer().getContent()).toBe("Done");
  });

  it("prefers the working indicator over the completed footer while a turn runs", () => {
    render(
      <TurnFooter
        isRunning
        inFlightTurnStartedAt={null}
        host={{ itemId: "a1", items: [prompt, assistant("a1", "Done")], startIndex: 1 }}
        strategy={strategy}
        supportsTimelineCursor={false}
      />,
    );

    expect(screen.getByTestId("turn-working-indicator")).toBeTruthy();
    expect(screen.queryByTestId("assistant-turn-footer")).toBeNull();
  });
});

describe("CompletedTurnFooterRow", () => {
  it("copies the whole response and passes on when it finished and how long it took", () => {
    const completedAt = at(9);
    const items = [
      prompt,
      assistant("a1:block:0", "First paragraph."),
      assistant("a1:block:1", "Second paragraph."),
    ];
    render(
      <CompletedTurnFooterRow
        strategy={strategy}
        items={items}
        startIndex={2}
        timing={{ completedAt, durationMs: 7_000 } as never}
        supportsTimelineCursor={false}
      />,
    );

    expect(footer().getContent()).toBe("First paragraph.\n\nSecond paragraph.");
    expect(footer()).toMatchObject({ completedAt, durationMs: 7_000 });
  });

  it("offers a fork only when there is a handler and a boundary to fork at", () => {
    const onForkAssistantTurn = vi.fn();
    const withoutIdentity = [prompt, assistant("a1", "Answer")];
    const view = render(
      <CompletedTurnFooterRow
        strategy={strategy}
        items={withoutIdentity}
        startIndex={1}
        supportsTimelineCursor
        onForkAssistantTurn={onForkAssistantTurn}
      />,
    );
    // No message id and no cursor: nothing names the point to fork from.
    expect(footer().onFork).toBeUndefined();

    const withCursor = [
      prompt,
      assistant("a1", "Answer", { timelineCursor: { epoch: "e1", seq: 4 } }),
    ];
    view.rerender(
      <CompletedTurnFooterRow
        strategy={strategy}
        items={withCursor}
        startIndex={1}
        supportsTimelineCursor
      />,
    );
    expect(footer().onFork).toBeUndefined();

    view.rerender(
      <CompletedTurnFooterRow
        strategy={strategy}
        items={withCursor}
        startIndex={1}
        supportsTimelineCursor
        onForkAssistantTurn={onForkAssistantTurn}
      />,
    );
    void footer().onFork?.("new-tab");

    expect(onForkAssistantTurn).toHaveBeenCalledWith({
      target: "new-tab",
      boundary: { boundaryCursor: { epoch: "e1", seq: 4 } },
    });
  });
});
