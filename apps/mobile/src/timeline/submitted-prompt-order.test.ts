import { describe, expect, it } from "vitest";
import { createUserMessage, type StreamItem } from "@/types/stream";
import {
  processTimelineResponse,
  type ProcessTimelineResponseInput,
  type ProcessTimelineResponseOutput,
} from "./session-stream-reducers";

const epoch = "epoch-1";
const clientMessageId = "submitted-prompt";
const seqTime = (seq: number) => new Date(seq * 1000);

type Payload = ProcessTimelineResponseInput["payload"];

/** One reply per seq, except the prompt row when the page reaches it. */
function page(
  direction: Payload["direction"],
  startSeq: number,
  endSeq: number,
  promptSeq: number,
  extra: Partial<Payload> = {},
): Payload {
  return {
    agentId: "agent",
    direction,
    projection: "projected",
    reset: false,
    epoch,
    window: { minSeq: 1, maxSeq: 200, nextSeq: 201 },
    startCursor: { seq: startSeq },
    endCursor: { seq: endSeq },
    entries: Array.from({ length: endSeq - startSeq + 1 }, (_, index) => {
      const seq = startSeq + index;
      return {
        seqStart: seq,
        seqEnd: seq,
        provider: "claude",
        timestamp: seqTime(seq).toISOString(),
        item:
          seq === promptSeq
            ? {
                type: "user_message" as const,
                text: "prompt",
                messageId: "provider-prompt",
                clientMessageId,
              }
            : { type: "assistant_message" as const, text: `${seq}`, messageId: `reply-${seq}` },
      };
    }),
    error: null,
    hasNewer: false,
    hasOlder: startSeq > 1,
    ...extra,
  };
}

function apply(
  payload: Payload,
  current: Pick<ProcessTimelineResponseOutput, "tail" | "head" | "cursor">,
) {
  return processTimelineResponse({
    payload,
    currentTail: current.tail,
    currentHead: current.head,
    currentCursor: current.cursor ?? undefined,
    isInitializing: false,
    hasActiveInitDeferred: false,
    initRequestDirection: "tail",
    sendingClientMessageIds: [clientMessageId],
  });
}

function prompt(submittedAtSeq: number) {
  return createUserMessage({ clientMessageId, text: "prompt", timestamp: seqTime(submittedAtSeq) });
}

function reply(seq: number): StreamItem {
  return {
    kind: "assistant_message",
    id: `reply-${seq}`,
    messageId: `reply-${seq}`,
    text: `${seq}`,
    timestamp: seqTime(seq),
    timelineCursor: { epoch, seq },
  };
}

function texts(state: Pick<ProcessTimelineResponseOutput, "tail" | "head">) {
  return [...state.tail, ...state.head].map((item) => ("text" in item ? item.text : item.kind));
}

function range(startSeq: number, endSeq: number) {
  return Array.from({ length: endSeq - startSeq + 1 }, (_, index) => `${startSeq + index}`);
}

describe("submitted prompt order after returning to a session", () => {
  const history = { epoch, startSeq: 1, endSeq: 10 };

  it.each([
    { name: "tail", tail: [reply(10), prompt(11)], head: [] },
    { name: "live head", tail: [reply(9)], head: [reply(10), prompt(11)] },
  ])("shows a $name prompt above replies that overflowed the latest page", ({ tail, head }) => {
    const resumed = apply(page("tail", 161, 200, 11), { tail, head, cursor: history });
    expect(texts(resumed)).toEqual(["prompt", ...range(161, 200)]);

    // Replies between the prompt and the latest page load below the prompt.
    const older = apply(page("before", 121, 160, 11), resumed);
    expect(texts(older)).toEqual(["prompt", ...range(121, 200)]);

    // The page that owns the prompt settles its canonical position.
    const settled = apply(page("before", 1, 120, 11), older);
    expect(texts(settled)).toEqual([...range(1, 10), "prompt", ...range(12, 200)]);
    expect(settled.acknowledgedClientMessageIds).toEqual([clientMessageId]);
  });

  it("shows the first prompt of a new session above its replies", () => {
    const resumed = apply(page("tail", 161, 200, 1), {
      tail: [prompt(1)],
      head: [],
      cursor: undefined,
    });
    expect(texts(resumed)).toEqual(["prompt", ...range(161, 200)]);
  });

  it("keeps the prompt above the latest page when an earlier window is merged", () => {
    const resumed = apply(page("tail", 161, 200, 50), {
      tail: [reply(10), prompt(50)],
      head: [],
      cursor: history,
    });
    const jumped = apply(page("before", 20, 40, 50, { mergeWindow: true }), resumed);
    expect(texts(jumped)).toEqual([...range(20, 40), "prompt", ...range(161, 200)]);

    const filled = apply(page("before", 121, 160, 50), jumped);
    expect(texts(filled)).toEqual([...range(20, 40), "prompt", ...range(121, 200)]);
  });

  it("keeps the prompt above the latest page when an overlapping window is merged", () => {
    const resumed = apply(page("tail", 161, 200, 50), {
      tail: [reply(10), prompt(50)],
      head: [],
      cursor: history,
    });
    const jumped = apply(page("before", 161, 180, 50, { mergeWindow: true }), resumed);
    expect(texts(jumped)).toEqual(["prompt", ...range(161, 200)]);
  });

  it("keeps a prompt the host has not recorded yet below the latest page", () => {
    const resumed = apply(page("tail", 161, 200, 201), {
      tail: [reply(10), prompt(201)],
      head: [],
      cursor: history,
    });
    expect(texts(resumed)).toEqual([...range(161, 200), "prompt"]);
  });
});
