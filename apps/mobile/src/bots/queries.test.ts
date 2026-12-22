import { describe, expect, it, vi } from "vitest";
import type { BotTurn } from "@ait/protocol/bot/types";
import { QueryClient } from "@tanstack/react-query";
import { botKeys, fetchBotHistory, setWorkspaceBot } from "./queries";

vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: vi.fn() }));

function turn(sequence: number, status: BotTurn["status"]): BotTurn {
  return {
    id: `turn-${sequence}`,
    conversationId: "conversation",
    messageId: `m-${sequence}`,
    sequence,
    generation: 1,
    text: `input ${sequence}`,
    images: [],
    replyTo: null,
    reply: status === "completed" ? "reply" : null,
    messages:
      status === "completed"
        ? [{ id: `reply-${sequence}`, text: "reply", status: "completed" }]
        : [],
    pendingPermissions: [],
    status,
    delivery: "pending",
    error: null,
    createdAt: "2026-10-12",
  };
}

it("does not let a pending status read undo removal or change another workspace", async () => {
  const queryClient = new QueryClient();
  const queryKey = botKeys.bot("server", "workspace");
  const otherKey = botKeys.bot("server", "other");
  const active = { state: { kind: "active" } };
  const oldRead = queryClient.prefetchQuery({ queryKey, queryFn: async () => active });
  const otherRead = queryClient.fetchQuery({ queryKey: otherKey, queryFn: async () => active });
  setWorkspaceBot(queryClient, "server", "workspace", null);
  await Promise.all([oldRead, otherRead]);
  expect(queryClient.getQueryData(queryKey)).toBeNull();
  expect(queryClient.getQueryData(otherKey)).toEqual(active);
  queryClient.clear();
});

describe("Bot receipt history", () => {
  it("refreshes active work and reads new input without fetching completed history again", async () => {
    const botRequest = vi
      .fn()
      .mockImplementation(async (method) =>
        method === "bot.turn.get.request"
          ? { turn: turn(2, "completed") }
          : { turns: [turn(3, "queued")], nextSequence: 3 },
      );
    const result = await fetchBotHistory({ botRequest }, "ws", "conversation", [
      turn(1, "completed"),
      turn(2, "running"),
    ]);
    expect(result.map((item) => [item.sequence, item.status])).toEqual([
      [1, "completed"],
      [2, "completed"],
      [3, "queued"],
    ]);
    expect(botRequest).toHaveBeenCalledWith("bot.turn.get.request", {
      workspaceId: "ws",
      turnId: "turn-2",
    });
    expect(botRequest).toHaveBeenCalledWith("bot.history.get.request", {
      workspaceId: "ws",
      conversationId: "conversation",
      afterSequence: 2,
      limit: 50,
    });
    expect(botRequest).toHaveBeenCalledTimes(2);
    for (const [, params] of botRequest.mock.calls) {
      expect(params).toHaveProperty("workspaceId", "ws");
      expect(params).not.toHaveProperty("botId");
    }
  });
  it("restores history across server pages and stops at the final page", async () => {
    const botRequest = vi
      .fn()
      .mockResolvedValueOnce({
        turns: Array.from({ length: 50 }, (_, index) => turn(index + 1, "completed")),
        nextSequence: 50,
      })
      .mockResolvedValueOnce({ turns: [turn(51, "completed")], nextSequence: 51 });
    expect(await fetchBotHistory({ botRequest }, "ws", "conversation")).toHaveLength(51);
    expect(botRequest.mock.calls[1][1]).toMatchObject({ afterSequence: 50 });
    expect(botRequest).toHaveBeenCalledTimes(2);
  });
});
