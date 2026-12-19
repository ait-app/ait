// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SideQuestionsState, SideTopic } from "@ait/protocol/messages";
import { BtwPanel, classifyBtwHistoryFailure } from "./provider-side-questions";
import { useBtwVisibilityStore } from "@/stores/btw-visibility-store";
import { useBtwPanelState } from "@/btw/use-panel";

const mocks = vi.hoisted(() => ({
  ask: vi.fn(),
  cancel: vi.fn(),
  history: vi.fn(),
  supported: vi.fn(),
  transfer: vi.fn(),
  clientReady: true,
  connected: true,
  focused: true,
  live: undefined as SideQuestionsState | undefined,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => mocks.connected,
  useHostRuntimeClient: () =>
    mocks.clientReady
      ? {
          askSideQuestion: mocks.ask,
          cancelSideQuestion: mocks.cancel,
          listSideQuestions: mocks.history,
          supportsSideQuestions: mocks.supported,
        }
      : null,
}));
vi.mock("@/btw/use-transfer", () => ({ useTransferSideQuestion: () => mocks.transfer }));
vi.mock("@/btw/use-floating-layout", () => ({
  useBtwFloatingLayout: () => ({
    frame: { left: 400, bottom: 144, width: 384, height: 420 },
    dragBounds: { minLeft: 8, maxLeft: 1048, minTop: 8, maxTop: 472 },
    layoutHeight: 900,
  }),
}));
vi.mock("@/composer/keyboard-scope", () => ({
  useComposerKeyboardScope: () => ({ isPaneFocused: mocks.focused }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({
      sessions: {
        server: {
          agents: new Map([
            [
              "agent",
              {
                title: "Main task",
                model: "selected-model",
                providerUi: { sideQuestions: mocks.live },
              },
            ],
          ]),
        },
      },
    }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <div>{text}</div>,
}));

const topic: SideTopic = {
  id: "topic",
  question: "First question",
  answer: "First answer",
  status: "complete",
  createdAt: 1,
  updatedAt: 2,
  leafId: null,
  strategy: "isolated",
  truncated: false,
};
const onOpenedChange = vi.fn();
const onRequestConsumed = vi.fn();
const anchorRef = { current: null };
const panel = (request: { question: string; key: number } | null = null, opened = true) => (
  <BtwPanel
    anchorRef={anchorRef}
    serverId="server"
    agentId="agent"
    workspaceId="workspace"
    disabled={false}
    opened={opened}
    request={request ? { ...request, owner: "server:agent" } : null}
    onRequestConsumed={onRequestConsumed}
    onOpenedChange={onOpenedChange}
  />
);

/** The production controller remains mounted while fullscreen/mode changes remove the panel. */
function ComposerPanelHarness({
  mounted = true,
  agentId = "agent",
  question = "Side question",
}: {
  mounted?: boolean;
  agentId?: string;
  question?: string;
}) {
  const controls = useBtwPanelState({ serverId: "server", agentId });
  return (
    <>
      <button onClick={() => controls.open(question)}>Open BTW</button>
      {mounted ? (
        <BtwPanel
          anchorRef={anchorRef}
          key={agentId}
          serverId="server"
          agentId={agentId}
          workspaceId="workspace"
          disabled={false}
          opened={controls.opened}
          request={controls.request}
          onRequestConsumed={controls.consume}
          onOpenedChange={controls.onOpenedChange}
        />
      ) : null}
    </>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.focused = true;
  mocks.clientReady = true;
  mocks.connected = true;
  mocks.live = undefined;
  mocks.history.mockResolvedValue({ records: [topic], omitted: 0 });
  mocks.ask.mockResolvedValue({ receipt: "accepted", recordId: "topic" });
  mocks.cancel.mockResolvedValue(true);
  mocks.supported.mockReturnValue(true);
  mocks.transfer.mockResolvedValue(undefined);
  useBtwVisibilityStore.setState({ hydrated: true, ended: [] });
  Element.prototype.scrollTo = vi.fn();
});
afterEach(cleanup);

it("follows up the selected topic and renders streamed native updates without touching the main writer", async () => {
  const view = render(panel());
  await screen.findByText("First answer");
  fireEvent.click(screen.getByTestId("side-question-follow"));
  fireEvent.change(screen.getByTestId("side-question-input"), { target: { value: "Follow up" } });
  fireEvent.click(screen.getByTestId("side-question-ask"));
  await waitFor(() =>
    expect(mocks.ask).toHaveBeenCalledWith({
      agentId: "agent",
      question: "Follow up",
      recordId: "topic",
    }),
  );
  mocks.live = { records: [{ ...topic, answer: "Streamed update", updatedAt: 3 }], omitted: 0 };
  view.rerender(panel());
  await screen.findByText("Streamed update");
});

it.each([true, false])(
  "loads and selects preserved history when the client becomes ready after opened=%s",
  async (opened) => {
    mocks.clientReady = false;
    mocks.live = { records: [], reveal: "topic", omitted: 0 };
    const view = render(panel(null, opened));
    await screen.findByTestId("btw-window");
    expect(mocks.history).not.toHaveBeenCalled();
    mocks.clientReady = true;
    view.rerender(panel(null, opened));
    await screen.findByText("First answer");
    expect(mocks.history).toHaveBeenCalledTimes(1);
    expect(mocks.ask).not.toHaveBeenCalled();
  },
);

it("waits for a retained client to reconnect before consuming an open command", async () => {
  mocks.connected = false;
  const request = { question: "Side question", key: 1 };
  const view = render(panel(request));
  await screen.findByTestId("btw-window");
  expect(mocks.history).not.toHaveBeenCalled();
  expect(mocks.ask).not.toHaveBeenCalled();
  expect(onRequestConsumed).not.toHaveBeenCalled();
  mocks.connected = true;
  view.rerender(panel(request));
  await waitFor(() => expect(mocks.ask).toHaveBeenCalledTimes(1));
  expect(onRequestConsumed).toHaveBeenCalledWith(1);
});

it("opens /btw question as a new topic and submits it exactly once after rerenders", async () => {
  const view = render(panel({ question: "Side question", key: 1 }));
  await waitFor(() => expect(mocks.ask).toHaveBeenCalledTimes(1));
  expect(mocks.ask).toHaveBeenCalledWith({
    agentId: "agent",
    question: "Side question",
    recordId: undefined,
  });
  view.rerender(panel({ question: "Side question", key: 1 }));
  await act(async () => {});
  expect(mocks.ask).toHaveBeenCalledTimes(1);
});

it("keeps admission pending without flashing an error or fetching competing history", async () => {
  const admission = Promise.withResolvers<{ receipt: string; recordId: string }>();
  mocks.ask.mockReturnValue(admission.promise);
  const view = render(panel({ question: "Side question", key: 1 }));
  await waitFor(() => expect(mocks.ask).toHaveBeenCalledTimes(1));
  expect(mocks.history).not.toHaveBeenCalled();

  mocks.live = {
    records: [],
    omitted: 0,
    pendingAcceptance: true,
    error: "Side-question acceptance is unknown; reconcile before asking again.",
  };
  view.rerender(panel());
  await act(async () => {});
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByTestId("side-question-ask")).toHaveProperty("disabled", true);
  expect(screen.getByTestId("side-question-input")).toHaveProperty("readOnly", false);

  mocks.live = {
    records: [{ ...topic, status: "running" }],
    runningId: "topic",
    omitted: 0,
    pendingAcceptance: false,
  };
  view.rerender(panel());
  fireEvent.keyDown(screen.getByTestId("side-question-input"), { key: "Enter" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(mocks.ask).toHaveBeenCalledTimes(1);

  mocks.history.mockResolvedValue(mocks.live);
  await act(async () => admission.resolve({ receipt: "accepted", recordId: "topic" }));
  await screen.findByText("First answer");
  fireEvent.click(screen.getByTestId("side-question-follow"));
  fireEvent.keyDown(screen.getByTestId("side-question-input"), { key: "Enter" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(mocks.history).toHaveBeenCalledTimes(1);
});

it.each(["snapshot", "failure"])(
  "ignores a late opening-history %s after a successful send",
  async (result) => {
    const openingHistory = Promise.withResolvers<SideQuestionsState>();
    mocks.live = { records: [topic], omitted: 0 };
    mocks.history.mockReturnValueOnce(openingHistory.promise).mockResolvedValue({
      records: [{ ...topic, answer: "New answer", updatedAt: 3 }],
      omitted: 0,
      pendingAcceptance: false,
    });
    render(panel());
    fireEvent.click(screen.getByTestId("side-question-follow"));
    fireEvent.change(screen.getByTestId("side-question-input"), {
      target: { value: "Follow up" },
    });
    fireEvent.click(screen.getByTestId("side-question-ask"));
    await screen.findByText("New answer");

    await act(async () => {
      if (result === "failure") openingHistory.reject(new Error("Stale history failed"));
      else
        openingHistory.resolve({
          records: [topic],
          omitted: 0,
          pendingAcceptance: true,
        });
    });
    expect(screen.getByText("New answer")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mocks.ask).toHaveBeenCalledTimes(1);
  },
);

it("uses confirmed history while the live admission snapshot is still pending", async () => {
  const admission = Promise.withResolvers<{ receipt: string; recordId: string }>();
  mocks.ask.mockReturnValue(admission.promise);
  const view = render(panel({ question: "Side question", key: 1 }));
  mocks.live = { records: [], omitted: 0, pendingAcceptance: true };
  view.rerender(panel());
  mocks.history.mockResolvedValue({ records: [topic], omitted: 0, pendingAcceptance: false });
  await act(async () => admission.resolve({ receipt: "accepted", recordId: "topic" }));
  await screen.findByText("First answer");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByTestId("side-question-end")).toHaveProperty("disabled", false);
});

it.each([true, false])(
  "discards history after a newer live update with an initial snapshot=%s",
  async (hasSnapshot) => {
    const history = Promise.withResolvers<SideQuestionsState>();
    mocks.live = hasSnapshot ? { records: [topic], omitted: 0 } : undefined;
    mocks.history.mockReturnValue(history.promise);
    const view = render(panel());
    mocks.live = { records: [{ ...topic, answer: "Live answer", updatedAt: 3 }], omitted: 0 };
    view.rerender(panel());
    await act(async () => history.resolve({ records: [topic], omitted: 0 }));
    expect(screen.getByText("Live answer")).toBeTruthy();
    expect(screen.queryByText("First answer")).toBeNull();
  },
);

it("preserves newer text typed while an earlier question is being admitted", async () => {
  const admission = Promise.withResolvers<{ receipt: string; recordId: string }>();
  mocks.ask.mockReturnValue(admission.promise);
  mocks.history.mockResolvedValue({ records: [], omitted: 0 });
  render(panel());
  fireEvent.click(screen.getByTestId("side-question-follow"));
  const input = screen.getByTestId("side-question-input");
  await waitFor(() =>
    expect(screen.getByTestId("side-question-ask")).toHaveProperty("disabled", true),
  );
  fireEvent.change(input, { target: { value: "First question" } });
  fireEvent.click(screen.getByTestId("side-question-ask"));
  fireEvent.change(input, { target: { value: "Newer draft" } });
  await act(async () => admission.resolve({ receipt: "accepted", recordId: "new-topic" }));
  expect(input).toHaveProperty("value", "Newer draft");
});

it("keeps the window open when cancellation cannot be confirmed", async () => {
  mocks.live = { records: [{ ...topic, status: "running" }], runningId: "topic", omitted: 0 };
  mocks.history.mockResolvedValue(mocks.live);
  mocks.cancel.mockRejectedValue(new Error("Connection lost"));
  render(panel());
  await screen.findByText("First answer");
  fireEvent.click(screen.getByTestId("side-question-end"));
  await screen.findByText("Connection lost");
  expect(onOpenedChange).not.toHaveBeenCalled();
  expect(mocks.cancel).toHaveBeenCalledWith({ agentId: "agent", recordId: "topic" });
});

it("closes only the BTW window after a confirmed cancel and retains the native history", async () => {
  mocks.live = {
    records: [{ ...topic, status: "running" }],
    runningId: "topic",
    reveal: "topic",
    omitted: 0,
  };
  mocks.history.mockResolvedValue(mocks.live);
  render(panel());
  await screen.findByText("First answer");
  fireEvent.click(screen.getByTestId("side-question-end"));
  await waitFor(() => expect(onOpenedChange).toHaveBeenCalledWith(false));
  expect(useBtwVisibilityStore.getState().ended).toContainEqual(["server:agent", "topic"]);
  expect(mocks.transfer).not.toHaveBeenCalled();
});

it("expands the selected multi-turn conversation and closes only after transfer succeeds", async () => {
  const history = Promise.withResolvers<SideQuestionsState>();
  const transfer = Promise.withResolvers<void>();
  mocks.history.mockReturnValue(history.promise);
  mocks.transfer.mockReturnValue(transfer.promise);

  render(panel());
  await act(async () => {
    history.resolve({
      records: [
        {
          ...topic,
          followUps: [
            {
              question: "Next",
              answer: "Next answer",
              status: "complete",
              createdAt: 3,
              updatedAt: 4,
            },
          ],
        },
      ],
      omitted: 0,
    });
  });

  expect(screen.getByText("Next answer")).toBeTruthy();
  const expand = screen.getByTestId("side-question-expand");
  expect(expand).toHaveProperty("disabled", false);
  fireEvent.click(expand);

  expect(mocks.transfer).toHaveBeenCalledExactlyOnceWith("topic");
  expect(onOpenedChange).not.toHaveBeenCalled();
  await act(async () => transfer.resolve());
  expect(onOpenedChange).toHaveBeenCalledWith(false);
  expect(mocks.ask).not.toHaveBeenCalled();
});

it("removes its portal when the source pane is no longer focused", async () => {
  const view = render(panel());
  await screen.findByText("First answer");
  mocks.focused = false;
  view.rerender(panel());
  expect(screen.queryByTestId("btw-window")).toBeNull();
});

it("keeps transport errors retryable on a capable host", () => {
  expect(classifyBtwHistoryFailure(new Error("offline"), true)).toEqual({
    kind: "retryable",
    message: "offline",
  });
  expect(classifyBtwHistoryFailure(new Error("old host"), false)).toEqual({ kind: "unsupported" });
});

const rpcError = (code: string, requestType: string, message: string) =>
  Object.assign(new Error(`${message} requestType=${requestType} code=${code}`), {
    name: "DaemonRpcError",
    code,
    requestType,
    requestId: "rpc-request",
  });

it.each(["unsupported_capability", "not_implemented"])(
  "recognizes a real %s RPC response as an unsupported host",
  async (code) => {
    const error = rpcError(
      code,
      "agent.side_question.history.request",
      "Method is not implemented yet",
    );
    expect(classifyBtwHistoryFailure(error, true)).toEqual({ kind: "unsupported" });
    mocks.history.mockRejectedValue(error);
    render(panel());
    await screen.findByText("btw.unsupportedHost");
    expect(screen.queryByText(/requestType=|code=/)).toBeNull();
  },
);

it("keeps a readable retryable RPC reason without exposing request metadata", () => {
  expect(
    classifyBtwHistoryFailure(
      rpcError("connection_lost", "agent.side_question.history.request", "Connection lost"),
      true,
    ),
  ).toEqual({ kind: "retryable", message: "Connection lost" });
});

it("keeps an unsupported ask dismissible and its draft intact without exposing RPC metadata", async () => {
  const admission = Promise.withResolvers<never>();
  mocks.ask.mockReturnValueOnce(admission.promise);
  render(panel({ question: "Side question", key: 1 }));
  await act(async () => {
    admission.reject(
      rpcError(
        "not_implemented",
        "agent.side_question.ask.request",
        "Method is not implemented yet",
      ),
    );
  });
  await screen.findByText("btw.unsupportedHost");
  expect(screen.getByTestId("side-question-input")).toHaveProperty("value", "Side question");
  expect(screen.queryByText(/requestType=|code=/)).toBeNull();
  const close = screen.getByTestId("side-question-end");
  expect(close).toHaveProperty("disabled", false);
  await act(async () => {
    fireEvent.click(close);
  });
  await waitFor(() => expect(onOpenedChange).toHaveBeenCalledWith(false));
  expect(mocks.ask).toHaveBeenCalledTimes(1);
});

it("does not resend an uncertain ask and waits for durable reconciliation before unlocking input", async () => {
  mocks.history.mockResolvedValue({ records: [], omitted: 0 });
  mocks.ask.mockResolvedValue({ receipt: "uncertain" });
  render(panel());
  await act(async () => {});
  fireEvent.click(screen.getByTestId("side-question-follow"));
  fireEvent.change(screen.getByTestId("side-question-input"), { target: { value: "Question" } });
  fireEvent.click(screen.getByTestId("side-question-ask"));
  await screen.findByText("btw.uncertain");
  expect(screen.getByTestId("side-question-ask")).toHaveProperty("disabled", true);
  expect(screen.getByTestId("side-question-end")).toHaveProperty("disabled", true);
  mocks.history.mockResolvedValue({ records: [], omitted: 0, pendingAcceptance: true });
  fireEvent.click(screen.getByText("common.actions.retry"));
  await act(async () => {});
  fireEvent.change(screen.getByTestId("side-question-input"), {
    target: { value: "Next question" },
  });
  expect(screen.getByTestId("side-question-ask")).toHaveProperty("disabled", true);
  expect(mocks.ask).toHaveBeenCalledTimes(1);
  mocks.history.mockResolvedValue({ records: [], omitted: 0, pendingAcceptance: false });
  fireEvent.click(screen.getByText("common.actions.retry"));
  await waitFor(() =>
    expect(screen.getByTestId("side-question-ask")).toHaveProperty("disabled", false),
  );
  expect(mocks.ask).toHaveBeenCalledTimes(1);
});

it("clears an uncertain receipt warning when a live snapshot confirms acceptance", async () => {
  mocks.ask.mockResolvedValue({ receipt: "uncertain" });
  const view = render(panel({ question: "Side question", key: 1 }));
  await screen.findByText("btw.uncertain");
  mocks.live = { records: [topic], omitted: 0, pendingAcceptance: false };
  view.rerender(panel());
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByTestId("side-question-end")).toHaveProperty("disabled", false);
  expect(mocks.ask).toHaveBeenCalledTimes(1);
});

it("reports unresolved acceptance from history when no local send is pending", async () => {
  mocks.history.mockResolvedValue({ records: [topic], omitted: 0, pendingAcceptance: true });
  render(panel());
  await screen.findByText("btw.uncertain");
  expect(screen.getByTestId("side-question-end")).toHaveProperty("disabled", true);
  expect(mocks.ask).not.toHaveBeenCalled();
});

it("shows the provider's specific unavailable reason without enabling a fake question path", async () => {
  mocks.history.mockResolvedValue({
    records: [],
    omitted: 0,
    available: false,
    unavailableReason: "Native side conversations are not exposed by this provider.",
  });
  render(panel());
  await screen.findByText("Native side conversations are not exposed by this provider.");
  fireEvent.click(screen.getByTestId("side-question-follow"));
  expect(screen.getByTestId("side-question-ask")).toHaveProperty("disabled", true);
  expect(mocks.ask).not.toHaveBeenCalled();
});

it("keeps an old host's window dismissible without attempting an unsupported ask", async () => {
  mocks.supported.mockReturnValue(false);
  mocks.history.mockRejectedValue(new Error("UnsupportedCapability"));
  render(panel({ question: "Side question", key: 1 }));
  await screen.findByText("btw.unsupportedHost");
  expect(mocks.ask).not.toHaveBeenCalled();
  expect(screen.getByTestId("side-question-end")).toHaveProperty("disabled", false);
  fireEvent.click(screen.getByTestId("side-question-end"));
  expect(onOpenedChange).toHaveBeenCalledWith(false);
});

it("does not replay an admitted command after the panel is really unmounted and remounted", async () => {
  const admission = Promise.withResolvers<{ receipt: string; recordId: string }>();
  mocks.ask.mockReturnValue(admission.promise);
  const view = render(<ComposerPanelHarness />);
  fireEvent.click(screen.getByText("Open BTW"));
  await waitFor(() => expect(mocks.ask).toHaveBeenCalledTimes(1));
  view.rerender(<ComposerPanelHarness mounted={false} />);
  expect(screen.queryByTestId("btw-window")).toBeNull();
  view.rerender(<ComposerPanelHarness />);
  await screen.findByTestId("btw-window");
  await act(async () => admission.resolve({ receipt: "accepted", recordId: "topic" }));
  expect(mocks.ask).toHaveBeenCalledTimes(1);
});

it("drops a pending command when its source changes and never forwards it to another agent", async () => {
  const view = render(<ComposerPanelHarness mounted={false} />);
  fireEvent.click(screen.getByText("Open BTW"));
  view.rerender(<ComposerPanelHarness agentId="different-agent" />);
  await act(async () => {});
  view.rerender(<ComposerPanelHarness />);
  await act(async () => {});
  expect(mocks.ask).not.toHaveBeenCalled();
  expect(screen.queryByTestId("btw-window")).toBeNull();
});

it("keeps a closed history-first window closed when its live reveal arrives later", async () => {
  mocks.history.mockResolvedValue({ records: [topic], reveal: "topic", omitted: 0 });
  const view = render(<ComposerPanelHarness question="" />);
  fireEvent.click(screen.getByText("Open BTW"));
  await screen.findByText("First answer");
  await act(async () => {});
  fireEvent.click(screen.getByTestId("side-question-end"));
  await waitFor(() => expect(screen.queryByTestId("btw-window")).toBeNull());
  mocks.live = { records: [topic], reveal: "topic", omitted: 0 };
  view.rerender(<ComposerPanelHarness question="" />);
  await act(async () => {});
  expect(useBtwVisibilityStore.getState().ended).toContainEqual(["server:agent", "topic"]);
  expect(screen.queryByTestId("btw-window")).toBeNull();
});

it("can expand preserved history when its runner is unavailable, without allowing another ask", async () => {
  mocks.history.mockResolvedValue({
    records: [topic],
    omitted: 0,
    available: false,
    unavailableReason: "Native side conversations are unavailable.",
  });
  render(panel());
  await screen.findByText("First answer");
  fireEvent.click(screen.getByTestId("side-question-follow"));
  expect(screen.getByTestId("side-question-ask")).toHaveProperty("disabled", true);
  expect(screen.getByTestId("side-question-expand")).toHaveProperty("disabled", false);
  fireEvent.click(screen.getByTestId("side-question-expand"));
  await waitFor(() => expect(mocks.transfer).toHaveBeenCalledWith("topic"));
  expect(onOpenedChange).toHaveBeenCalledWith(false);
  expect(mocks.ask).not.toHaveBeenCalled();
});

it("keeps an unknown history closed when its first history and live reveal arrive after dismissal", async () => {
  const history = Promise.withResolvers<SideQuestionsState>();
  mocks.history.mockReturnValue(history.promise);
  const view = render(<ComposerPanelHarness question="" />);
  fireEvent.click(screen.getByText("Open BTW"));
  await screen.findByTestId("btw-window");
  fireEvent.click(screen.getByTestId("side-question-end"));
  await waitFor(() => expect(screen.queryByTestId("btw-window")).toBeNull());
  expect(useBtwVisibilityStore.getState().ended).toContainEqual(["server:agent", "*"]);
  await act(async () => history.resolve({ records: [topic], reveal: "topic", omitted: 0 }));
  mocks.live = { records: [topic], reveal: "topic", omitted: 0 };
  view.rerender(<ComposerPanelHarness question="" />);
  await act(async () => {});
  expect(screen.queryByTestId("btw-window")).toBeNull();
  fireEvent.click(screen.getByText("Open BTW"));
  await screen.findByText("First answer");
  expect(mocks.ask).not.toHaveBeenCalled();
});

const running: SideQuestionsState = {
  records: [{ ...topic, status: "running" }],
  runningId: "topic",
  omitted: 0,
};

it("says the agent is busy instead of asking over a question still running", async () => {
  mocks.live = running;
  mocks.history.mockResolvedValue(running);
  render(panel());
  await screen.findByText("First answer");
  fireEvent.click(screen.getByTestId("side-question-follow"));
  fireEvent.change(screen.getByTestId("side-question-input"), { target: { value: "Another" } });

  fireEvent.keyDown(screen.getByTestId("side-question-input"), { key: "Enter" });

  expect(await screen.findByText("btw.busy")).toBeTruthy();
  expect(mocks.ask).not.toHaveBeenCalled();
});

it("explains a question the host refused", async () => {
  mocks.ask.mockResolvedValue({ receipt: "rejected", reason: "busy" });
  render(panel({ question: "Side question", key: 1 }));

  await waitFor(() => expect(mocks.ask).toHaveBeenCalledOnce());
  expect(await screen.findByRole("alert")).toBeTruthy();
});

it("reports a stop the host did not confirm, and refreshes after one it did", async () => {
  mocks.live = running;
  mocks.history.mockResolvedValue(running);
  mocks.cancel.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(panel());
  await screen.findByText("First answer");
  fireEvent.click(screen.getByTestId("side-question-follow"));

  fireEvent.click(screen.getByTestId("side-question-cancel"));
  expect(await screen.findByText("btw.cancelFailed")).toBeTruthy();
  expect(onOpenedChange).not.toHaveBeenCalled();

  const historyCalls = mocks.history.mock.calls.length;
  fireEvent.click(screen.getByTestId("side-question-cancel"));
  await waitFor(() => expect(mocks.history.mock.calls.length).toBeGreaterThan(historyCalls));
  expect(mocks.cancel).toHaveBeenCalledTimes(2);
  expect(onOpenedChange).not.toHaveBeenCalled();
});

it("ignores close while the host has not acknowledged the last question", async () => {
  mocks.live = { records: [topic], omitted: 0, pendingAcceptance: true };
  // The opening history read is newer than the snapshot, so it must agree.
  mocks.history.mockResolvedValue(mocks.live);
  render(panel());
  await screen.findByTestId("btw-window");
  await waitFor(() => expect(mocks.history).toHaveBeenCalled());

  fireEvent.click(screen.getByTestId("side-question-end"));
  await act(async () => {});

  expect(mocks.cancel).not.toHaveBeenCalled();
  expect(onOpenedChange).not.toHaveBeenCalled();
});

it("keeps the window open with the reason when moving the conversation fails", async () => {
  const history = Promise.withResolvers<SideQuestionsState>();
  mocks.history.mockReturnValue(history.promise);
  mocks.transfer.mockRejectedValue(new Error("Workspace is busy"));
  render(panel());
  // Flush the history update and the press handler it enables before clicking.
  await act(async () => history.resolve({ records: [topic], omitted: 0 }));

  expect(screen.getByText("First answer")).toBeTruthy();
  fireEvent.click(screen.getByTestId("side-question-expand"));

  expect(mocks.transfer).toHaveBeenCalledExactlyOnceWith("topic");
  expect(await screen.findByText("Workspace is busy")).toBeTruthy();
  expect(onOpenedChange).not.toHaveBeenCalled();
});

it("starts a new conversation and returns to an earlier one from the history", async () => {
  const second: SideTopic = { ...topic, id: "second", question: "Second", answer: "Second answer" };
  mocks.history.mockResolvedValue({ records: [second, topic], omitted: 0 });
  render(panel());
  await screen.findByText("Second answer");

  fireEvent.click(screen.getByTestId("side-question-new"));
  expect(screen.queryByText("Second answer")).toBeNull();

  fireEvent.click(screen.getByTestId("side-question-history"));
  fireEvent.click(screen.getByTestId("side-question-topic-pick-topic"));

  expect(screen.getByText("First answer")).toBeTruthy();
  expect(screen.queryByTestId("side-question-topic-pick-second")).toBeNull();
});
