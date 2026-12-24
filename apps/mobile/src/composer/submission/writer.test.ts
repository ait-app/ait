import { afterEach, expect, test } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { useSessionStore } from "@/stores/session-store";
import type { UserMessageItem } from "@/types/stream";
import { createMessageSubmissionWriter } from "./writer";

const CANONICAL_ONLY_SERVER_ID = "canonical-only";

function submittedMessage(clientMessageId: string): UserMessageItem {
  return {
    kind: "user_message",
    id: clientMessageId,
    clientMessageId,
    text: "hello",
    timestamp: new Date("2026-07-31T10:00:00.000Z"),
  };
}

function initializeSession(serverId: string, features: Record<string, boolean>): void {
  const store = useSessionStore.getState();
  store.initializeSession(serverId, null as unknown as DaemonClient);
  store.updateSessionServerInfo(serverId, {
    serverId,
    hostname: null,
    version: "0.2.6",
    features,
  });
}

function submissionIds(serverId: string): string[] {
  return (
    useSessionStore.getState().sessions[serverId]?.messageSubmissions.get("agent-1") ?? []
  ).map((submission) => submission.clientMessageId);
}

afterEach(() => {
  useSessionStore.getState().clearSession(CANONICAL_ONLY_SERVER_ID);
});

test("tracks submissions when canonical prompts are supported", () => {
  initializeSession(CANONICAL_ONLY_SERVER_ID, { canonicalSubmittedPrompts: true });

  createMessageSubmissionWriter(CANONICAL_ONLY_SERVER_ID).begin(
    "agent-1",
    submittedMessage("canonical-only-message"),
  );

  expect(submissionIds(CANONICAL_ONLY_SERVER_ID)).toEqual(["canonical-only-message"]);
});

test("accepts and rejects tracked submissions", () => {
  initializeSession(CANONICAL_ONLY_SERVER_ID, { canonicalSubmittedPrompts: true });
  const writer = createMessageSubmissionWriter(CANONICAL_ONLY_SERVER_ID);
  writer.begin("agent-1", submittedMessage("accepted"));
  writer.begin("agent-1", submittedMessage("rejected"));

  writer.accept("agent-1", "accepted");
  writer.reject("agent-1", "rejected");

  expect(submissionIds(CANONICAL_ONLY_SERVER_ID)).not.toContain("rejected");
});

test("shows and withdraws a submission in the stream on hosts without tracking", () => {
  initializeSession(CANONICAL_ONLY_SERVER_ID, {});
  const writer = createMessageSubmissionWriter(CANONICAL_ONLY_SERVER_ID);
  const streamIds = () =>
    [
      ...(useSessionStore
        .getState()
        .sessions[CANONICAL_ONLY_SERVER_ID]?.agentStreamTail.get("agent-1") ?? []),
      ...(useSessionStore
        .getState()
        .sessions[CANONICAL_ONLY_SERVER_ID]?.agentStreamHead.get("agent-1") ?? []),
    ].map((item) => item.id);

  writer.begin("agent-1", submittedMessage("untracked"));
  expect(streamIds()).toContain("untracked");
  expect(submissionIds(CANONICAL_ONLY_SERVER_ID)).toEqual([]);
  writer.accept("agent-1", "untracked");
  expect(streamIds()).toContain("untracked");
  expect(submissionIds(CANONICAL_ONLY_SERVER_ID)).toEqual([]);

  expect(writer.reject("agent-1", "untracked")).toBe("rejected");
  expect(streamIds()).not.toContain("untracked");
});

test("writes nothing for a host without a session", () => {
  const writer = createMessageSubmissionWriter("missing-host");

  writer.begin("agent-1", submittedMessage("lost"));

  expect(writer.reject("agent-1", "lost")).toBe("rejected");
  expect(useSessionStore.getState().sessions["missing-host"]).toBeUndefined();
});
