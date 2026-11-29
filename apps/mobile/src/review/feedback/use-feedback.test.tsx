// @vitest-environment jsdom
import "@/test/window-local-storage";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { FLOATING_ACTION_BUTTON_CLEARANCE } from "@/components/ui/floating-action-button";
import { buttonControlHeight } from "@/components/ui/control-geometry";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { SPACING } from "@/styles/theme";
import {
  addReviewDraftComment,
  getReviewDraftComments,
  resetReviewDraftStore,
  type ReviewDraftComment,
} from "../store";
import type { FeedbackAttachment } from "./index";
import { useReviewFeedback } from "./use-feedback";

const h = vi.hoisted(() => ({
  client: { current: null as null | { id: string } },
  connected: { current: true },
  sendBehavior: { current: "interrupt" as "interrupt" | "steer" | "queue" },
  compact: { current: false },
  dispatch: vi.fn(),
  turnFor: vi.fn((_session: unknown, _agentId: string) => ({ turnId: null as string | null })),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async () => null,
    setItem: async () => {},
    removeItem: async () => {},
  },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => h.client.current,
  useHostRuntimeIsConnected: () => h.connected.current,
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { sendBehavior: h.sendBehavior.current } }),
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => h.compact.current,
}));
vi.mock("@/composer/actions", () => ({ dispatchComposerAgentMessage: h.dispatch }));
vi.mock("@/composer/submission/writer", () => ({
  createMessageSubmissionWriter: (serverId: string) => ({ writerFor: serverId }),
}));
vi.mock("@/stores/session-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/session-store")>()),
  selectAgentTurnPresentation: h.turnFor,
}));

const SERVER_ID = "local";
const WORKSPACE_ID = "ws-1";
const workspaceKey = buildWorkspaceTabPersistenceKey({
  serverId: SERVER_ID,
  workspaceId: WORKSPACE_ID,
})!;
let draft = 0;
let reviewDraftKey = "";

function addComment(body: string, lineNumber = 2): ReviewDraftComment {
  return addReviewDraftComment({
    key: reviewDraftKey,
    comment: { filePath: "sample.ts", side: "new", lineNumber, body },
  });
}

function attachmentFor(comments: readonly ReviewDraftComment[]): FeedbackAttachment {
  const line = {
    type: "add" as const,
    content: "const value = 1",
    oldLineNumber: null,
    newLineNumber: 2,
  };
  return {
    kind: "review",
    reviewDraftKey,
    commentCount: comments.length,
    attachment: {
      type: "review",
      mimeType: "application/paseo-review",
      cwd: "/workspace",
      mode: "uncommitted",
      baseRef: null,
      comments: comments.map((comment) => ({
        filePath: comment.filePath,
        side: comment.side,
        lineNumber: comment.lineNumber,
        body: comment.body,
        context: { hunkHeader: "@@ -1 +1 @@", targetLine: line, lines: [line] },
      })),
    },
  };
}

function openAgentTab(agentId: string) {
  act(() => {
    useWorkspaceLayoutStore
      .getState()
      .openTab({ workspaceKey, target: { kind: "agent", agentId }, intent: "new" });
  });
}

function mount(attachment: FeedbackAttachment | null, workspaceId: string | undefined) {
  return renderHook(
    (props: { attachment: FeedbackAttachment | null }) =>
      useReviewFeedback({
        reviewDraftKey,
        serverId: SERVER_ID,
        workspaceId,
        attachment: props.attachment,
      }),
    { initialProps: { attachment } },
  );
}

const initialLayout = useWorkspaceLayoutStore.getState();

beforeEach(async () => {
  await i18n.changeLanguage("en");
  draft += 1;
  reviewDraftKey = `draft-${draft}`;
  h.client.current = { id: "client" };
  h.connected.current = true;
  h.sendBehavior.current = "interrupt";
  h.compact.current = false;
  h.dispatch.mockResolvedValue(undefined);
  h.turnFor.mockReturnValue({ turnId: null });
});

afterEach(() => {
  cleanup();
  resetReviewDraftStore();
  useWorkspaceLayoutStore.setState(initialLayout, true);
  vi.clearAllMocks();
});

describe("useReviewFeedback", () => {
  it("has nobody to send to outside a workspace", () => {
    addComment("first");
    const { result } = mount(null, undefined);

    expect(result.current.state).toMatchObject({
      commentCount: 1,
      recipients: [],
      disabledReason: "no-agents",
      canSend: false,
    });
  });

  it("reserves room for the action only while comments are drafted", () => {
    const wide = mount(null, WORKSPACE_ID);
    expect(wide.result.current.clearance).toBe(0);
    act(() => {
      addComment("first");
    });
    expect(wide.result.current.clearance).toBe(buttonControlHeight.sm + SPACING[4] + 44);
    wide.unmount();

    h.compact.current = true;
    const compact = mount(null, WORKSPACE_ID);
    expect(compact.result.current.clearance).toBe(FLOATING_ACTION_BUTTON_CLEARANCE + 44);
  });

  it("follows agent tabs, the host connection and the diff context as they change", () => {
    const comment = addComment("first");
    const view = mount(null, WORKSPACE_ID);
    expect(view.result.current.state.disabledReason).toBe("no-agents");

    openAgentTab("agent-1");
    expect(view.result.current.state.recipients.map((recipient) => recipient.agentId)).toEqual([
      "agent-1",
    ]);
    expect(view.result.current.state.disabledReason).toBe("no-context");

    view.rerender({ attachment: attachmentFor([comment]) });
    expect(view.result.current.state).toMatchObject({
      disabledReason: null,
      canSend: true,
      sendableCommentCount: 1,
    });

    h.connected.current = false;
    view.rerender({ attachment: attachmentFor([comment]) });
    expect(view.result.current.state).toMatchObject({
      disabledReason: "disconnected",
      canSend: false,
    });
  });

  it("sends the review to the only agent, interrupting its turn, and clears what was sent", async () => {
    const comment = addComment("first");
    openAgentTab("agent-1");
    const attachment = attachmentFor([comment]);
    const { result } = mount(attachment, WORKSPACE_ID);

    await act(() => result.current.model.press());

    expect(h.dispatch).toHaveBeenCalledTimes(1);
    const sent = h.dispatch.mock.calls[0]![0];
    expect(sent).toMatchObject({
      client: h.client.current,
      agentId: "agent-1",
      text: "Please address this code review.",
      attachments: [attachment],
      submission: { writerFor: SERVER_ID },
      activeTurnBehavior: "interrupt",
      activeTurnId: undefined,
    });
    await expect(sent.encodeImages()).resolves.toEqual([]);
    expect(h.turnFor).not.toHaveBeenCalled();
    expect(result.current.state.phase).toMatchObject({
      kind: "sent",
      recipient: { agentId: "agent-1" },
    });
    expect(getReviewDraftComments(reviewDraftKey)).toEqual([]);
    expect(result.current.clearance).toBe(0);
  });

  it("keeps a comment drafted after the attachment was built", async () => {
    const comment = addComment("first");
    openAgentTab("agent-1");
    const { result } = mount(attachmentFor([comment]), WORKSPACE_ID);
    let later: ReviewDraftComment | undefined;
    act(() => {
      later = addComment("second", 9);
    });

    await act(() => result.current.model.press());

    expect(getReviewDraftComments(reviewDraftKey)).toEqual([later]);
  });

  it("steers the agent's active turn when the reviewer prefers steering", async () => {
    h.sendBehavior.current = "steer";
    h.turnFor.mockReturnValue({ turnId: "turn-7" });
    const comment = addComment("first");
    openAgentTab("agent-1");
    openAgentTab("agent-2");
    const { result } = mount(attachmentFor([comment]), WORKSPACE_ID);

    await act(() => result.current.model.press());
    expect(result.current.state.phase.kind).toBe("choosing");
    expect(h.dispatch).not.toHaveBeenCalled();

    await act(() => result.current.model.send("agent-2"));
    expect(h.dispatch.mock.calls[0]![0]).toMatchObject({
      agentId: "agent-2",
      activeTurnBehavior: "steer",
      activeTurnId: "turn-7",
    });
    expect(h.turnFor).toHaveBeenCalledWith(undefined, "agent-2");
  });

  it("steers without a turn id when the agent has no active turn", async () => {
    h.sendBehavior.current = "steer";
    const comment = addComment("first");
    openAgentTab("agent-1");
    const { result } = mount(attachmentFor([comment]), WORKSPACE_ID);

    await act(() => result.current.model.press());
    expect(h.dispatch.mock.calls[0]![0]).toMatchObject({
      activeTurnBehavior: "steer",
      activeTurnId: undefined,
    });
  });

  it("fails without sending when the host client has gone away", async () => {
    h.client.current = null;
    const comment = addComment("first");
    openAgentTab("agent-1");
    const { result } = mount(attachmentFor([comment]), WORKSPACE_ID);

    await act(() => result.current.model.press());

    expect(h.dispatch).not.toHaveBeenCalled();
    expect(result.current.state.phase).toEqual({
      kind: "failed",
      message: i18n.t("workspace.terminal.hostDisconnected"),
    });
    expect(getReviewDraftComments(reviewDraftKey)).toEqual([comment]);
  });

  it("reports a generic failure when the send rejects without an error", async () => {
    h.dispatch.mockRejectedValueOnce("nope");
    const comment = addComment("first");
    openAgentTab("agent-1");
    const { result } = mount(attachmentFor([comment]), WORKSPACE_ID);

    await act(() => result.current.model.press());

    expect(result.current.state.phase).toEqual({
      kind: "failed",
      message: "Failed to send feedback. Try again.",
    });
    expect(getReviewDraftComments(reviewDraftKey)).toEqual([comment]);
  });
});
