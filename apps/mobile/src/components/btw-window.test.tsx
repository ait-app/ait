/** @vitest-environment jsdom */
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import type { SideQuestionsState, SideTopic } from "@ait/protocol/messages";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { BtwWindow, type BtwWindowProps } from "@/components/btw-window";

vi.mock("@/components/btw-conversation", () => ({
  BtwConversation: ({ topic }: { topic: { id: string } }) => (
    <article data-testid="conversation">{topic.id}</article>
  ),
}));

const TOPIC = { id: "topic-2" } as unknown as SideTopic;

function questions(overrides: Partial<SideQuestionsState> = {}): SideQuestionsState {
  return { records: [], runningId: null, ...overrides } as unknown as SideQuestionsState;
}

function renderWindow(props: Partial<BtwWindowProps> = {}) {
  const handlers = {
    onDraftChange: vi.fn(),
    onSubmit: vi.fn(),
    onCancel: vi.fn(),
    onClose: vi.fn(),
    onTransfer: vi.fn(),
    onNew: vi.fn(),
    onHistoryToggle: vi.fn(),
    onSelectTopic: vi.fn(),
    onRetry: vi.fn(),
  };
  const view = render(
    <BtwWindow
      sourceTitle="Fix the login flow"
      state={questions()}
      topic={null}
      draft=""
      error={null}
      loading={false}
      pending={false}
      disabled={false}
      historyOpen={false}
      canTransfer
      {...handlers}
      {...props}
    />,
  );
  return { ...handlers, container: view.container };
}

function isDisabled(testId: string): boolean {
  return screen.getByTestId(testId).getAttribute("aria-disabled") === "true";
}

function input(): HTMLTextAreaElement {
  return screen.getByTestId("side-question-input") as HTMLTextAreaElement;
}

function pressKey(init: KeyboardEventInit): boolean {
  const event = createEvent.keyDown(input(), init);
  fireEvent(input(), event);
  return event.defaultPrevented;
}

afterEach(cleanup);

describe("side question window", () => {
  it("opens as a place to read and shows the composer once a follow-up is asked for", () => {
    const handlers = renderWindow();
    expect(screen.getByTestId("btw-window").getAttribute("aria-label")).toBe("BTW");
    expect(screen.getByTestId("side-question-source").textContent).toBe("From Fix the login flow");
    expect(screen.getByTestId("side-question-transcript").textContent).toBe(
      "Ask about this conversationA separate space to think something through while your main conversation continues.",
    );
    expect(screen.queryByTestId("side-question-input")).toBeNull();

    fireEvent.click(screen.getByTestId("side-question-follow"));
    expect(screen.queryByTestId("side-question-follow")).toBeNull();
    expect(input().getAttribute("placeholder")).toBe("Ask a side question…");
    expect(document.activeElement).toBe(input());
    // Nothing to send yet.
    expect(isDisabled("side-question-ask")).toBe(true);
    fireEvent.change(input(), { target: { value: "why this flag?" } });
    expect(handlers.onDraftChange).toHaveBeenCalledWith("why this flag?");
  });

  it("shows the composer straight away for a kept draft and sends it", () => {
    const handlers = renderWindow({ draft: "why this flag?", topic: TOPIC });
    expect(input().value).toBe("why this flag?");
    expect(input().getAttribute("placeholder")).toBe("Ask a follow-up…");
    expect(screen.getByTestId("conversation").textContent).toBe("topic-2");
    expect(isDisabled("side-question-ask")).toBe(false);
    fireEvent.click(screen.getByTestId("side-question-ask"));
    expect(handlers.onSubmit).toHaveBeenCalledOnce();
  });

  it("sends on Enter and keeps Shift+Enter and input-method confirmation for typing", () => {
    const handlers = renderWindow({ draft: "why?" });
    expect(pressKey({ key: "Enter", shiftKey: true })).toBe(false);
    expect(pressKey({ key: "Enter", isComposing: true })).toBe(false);
    expect(pressKey({ key: "a" })).toBe(false);
    expect(handlers.onSubmit).not.toHaveBeenCalled();
    expect(pressKey({ key: "Enter" })).toBe(true);
    expect(handlers.onSubmit).toHaveBeenCalledOnce();
  });

  it.each([
    [{ draft: "   " }, "a blank draft"],
    [{ draft: "why?", disabled: true }, "a disabled window"],
    [{ draft: "why?", pending: true }, "a pending request"],
    [{ draft: "why?", loading: true }, "a loading topic"],
  ] as Array<[Partial<BtwWindowProps>, string]>)("cannot send with %o (%s)", (props) => {
    renderWindow({ topic: TOPIC, ...props });
    if (!screen.queryByTestId("side-question-ask")) {
      fireEvent.click(screen.getByTestId("side-question-follow"));
    }
    expect(isDisabled("side-question-ask")).toBe(true);
  });

  it("offers stop instead of send while a question is running, and locks topic changes", () => {
    const handlers = renderWindow({
      draft: "next question",
      topic: TOPIC,
      state: questions({ runningId: "topic-2" } as Partial<SideQuestionsState>),
    });
    expect(screen.queryByTestId("side-question-ask")).toBeNull();
    fireEvent.click(screen.getByTestId("side-question-cancel"));
    expect(handlers.onCancel).toHaveBeenCalledOnce();
    expect(isDisabled("side-question-new")).toBe(true);
    expect(isDisabled("side-question-expand")).toBe(true);
    // Closing stays possible while it runs, unless the window itself is disabled.
    expect(isDisabled("side-question-end")).toBe(false);
  });

  it("keeps the window open when closing is blocked or a running question cannot be stopped", () => {
    renderWindow({ closeBlocked: true });
    expect(isDisabled("side-question-end")).toBe(true);
    cleanup();
    renderWindow({
      disabled: true,
      draft: "x",
      state: questions({ runningId: "topic-2" } as Partial<SideQuestionsState>),
    });
    expect(isDisabled("side-question-end")).toBe(true);
    expect(isDisabled("side-question-cancel")).toBe(true);
  });

  it("starts, expands, lists and closes side conversations from the header", () => {
    const handlers = renderWindow();
    fireEvent.click(screen.getByTestId("side-question-new"));
    expect(handlers.onNew).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("side-question-history"));
    expect(handlers.onHistoryToggle).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("side-question-expand"));
    expect(handlers.onTransfer).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("side-question-end"));
    expect(handlers.onClose).toHaveBeenCalledOnce();
    expect(screen.getByTestId("side-question-end").getAttribute("aria-label")).toBe(
      "Close side conversation",
    );
  });

  it("cannot expand a conversation that has nothing to transfer", () => {
    const handlers = renderWindow({ canTransfer: false });
    expect(isDisabled("side-question-expand")).toBe(true);
    fireEvent.click(screen.getByTestId("side-question-expand"));
    expect(handlers.onTransfer).not.toHaveBeenCalled();
  });

  it("lists earlier side conversations by title, falling back to the question, and opens one", () => {
    const handlers = renderWindow({
      historyOpen: true,
      topic: TOPIC,
      state: questions({
        records: [
          { id: "topic-1", title: null, question: "What does the retry flag do?" },
          { id: "topic-2", title: "Token refresh", question: "How are tokens refreshed?" },
        ],
      } as Partial<SideQuestionsState>),
    });
    const first = screen.getByTestId("side-question-topic-pick-topic-1");
    const second = screen.getByTestId("side-question-topic-pick-topic-2");
    expect(first.textContent).toBe("What does the retry flag do?");
    expect(second.textContent).toBe("Token refresh");
    fireEvent.click(first);
    expect(handlers.onSelectTopic).toHaveBeenCalledWith("topic-1");
  });

  it("says so when there is no history yet", () => {
    const { container } = renderWindow({ historyOpen: true });
    expect(container.textContent).toContain("No side conversations yet.");
  });

  it("shows a failure with a retry that waits for the pending request", () => {
    const handlers = renderWindow({ error: "The host rejected the question" });
    expect(screen.getByRole("alert").textContent).toBe("The host rejected the question");
    fireEvent.click(screen.getByText("Retry"));
    expect(handlers.onRetry).toHaveBeenCalledOnce();
    cleanup();
    const pending = renderWindow({ error: "The host rejected the question", pending: true });
    fireEvent.click(screen.getByText("Retry"));
    expect(pending.onRetry).not.toHaveBeenCalled();
  });

  it("shows neither the empty state nor a conversation while a topic loads", () => {
    renderWindow({ loading: true });
    expect(screen.getByTestId("side-question-transcript").textContent).toBe("");
    expect(screen.queryByTestId("conversation")).toBeNull();
  });

  it("marks the composer while the pointer is over it and while the field has focus", () => {
    renderWindow({ draft: "why?" });
    const compose = screen.getByTestId("side-question-compose");
    const look = () => compose.getAttribute("style");
    fireEvent.blur(input());
    const atRest = look();
    fireEvent.pointerEnter(compose);
    const hovered = look();
    expect(hovered).not.toBe(atRest);
    fireEvent.pointerLeave(compose);
    expect(look()).toBe(atRest);
    fireEvent.focus(input());
    expect(look()).not.toBe(atRest);
    expect(look()).not.toBe(hovered);
    fireEvent.blur(input());
    expect(look()).toBe(atRest);
  });
});
