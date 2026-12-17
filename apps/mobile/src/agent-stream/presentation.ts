import { isOrchestrationNotificationMetadata } from "@/agent-controls/orchestration";
import {
  prepareToolCallHistory,
  projectToolCallDetailLevel,
  type PreparedToolCallHistory,
  type ToolCallDetailLevel,
} from "@/tool-calls/detail-level/projection";
import type {
  AssistantMessageItem,
  NotificationItem,
  StreamItem,
  UserMessageItem,
} from "@/types/stream";
import { splitMarkdownBlocks } from "@/utils/split-markdown-blocks";
import { isTurnSnapshot } from "./turn-changes/snapshot";
import { createTurnThinkingProjection } from "./thinking-by-turn";

export interface OrchestrationHandoffGroup {
  id: string;
  items: readonly NotificationItem[];
  latest: NotificationItem;
}

function isOrchestrationHandoffItem(item: StreamItem): item is NotificationItem {
  return item.kind === "notification" && isOrchestrationNotificationMetadata(item.metadata);
}

function sameHandoffItems(
  left: readonly NotificationItem[],
  right: readonly NotificationItem[],
): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

interface PresentationInput {
  tail: StreamItem[];
  head: StreamItem[];
  level: ToolCallDetailLevel;
  isTurnActive: boolean;
}

function retainItems(previous: StreamItem[], next: StreamItem[]): StreamItem[] {
  return previous.length === next.length && previous.every((item, index) => item === next[index])
    ? previous
    : next;
}

/**
 * The source message a display row belongs to. Every assistant message is split into
 * Markdown blocks, so an assistant row id never equals its message id; anything that
 * addresses a message — find, scroll-to-message, history reveal — asks for this.
 */
export function getStreamItemMessageId(item: StreamItem): string {
  return item.kind === "assistant_message" ? (item.blockGroupId ?? item.id) : item.id;
}

/**
 * A block is reusable only when it still stands for the same source state. Text and
 * turn are what the reader sees; cursor and timestamp are what the timeline reads back
 * through the row — a reused block carrying a pre-canonical cursor reports a stale
 * reading position and weakens fork-boundary resolution.
 */
function isReusableBlock(block: AssistantMessageItem, source: AssistantMessageItem, id: string) {
  return (
    block.id === id &&
    block.turnId === source.turnId &&
    block.timestamp.getTime() === source.timestamp.getTime() &&
    block.timelineCursor?.epoch === source.timelineCursor?.epoch &&
    block.timelineCursor?.seq === source.timelineCursor?.seq
  );
}

/** Project native messages into Markdown blocks and tool-call groups. */
export function createStreamPresentation() {
  const projectThinking = createTurnThinkingProjection();
  const userMessageCache = new WeakMap<UserMessageItem, UserMessageItem>();

  function presentUserMessage(item: UserMessageItem): UserMessageItem {
    const cached = userMessageCache.get(item);
    if (cached) return cached;

    // Recognize the complete voice envelope, including older messages without the
    // instruction suffix. Leave quoted examples and unrelated XML untouched.
    const spokenInput =
      /^\s*<spoken-input>([\s\S]*?)<\/spoken-input>(?:\s*<instruction>This message was spoken by the user\.[\s\S]*?<\/instruction>)?\s*$/.exec(
        item.text,
      );
    const projected = spokenInput ? { ...item, text: spokenInput[1].trim() } : item;
    userMessageCache.set(item, projected);
    return projected;
  }

  const blocksBySource = new WeakMap<AssistantMessageItem, AssistantMessageItem[]>();
  let liveSources = new Map<string, AssistantMessageItem>();
  let historySource: StreamItem[] | undefined;
  let historyRows: StreamItem[] = [];
  let displayTail: StreamItem[] = [];
  let displayHistory: StreamItem[] | undefined;
  let promotedRows: StreamItem[] = [];
  let preparedTail: StreamItem[] | undefined;
  let preparedLevel: ToolCallDetailLevel | undefined;
  let preparedHistory: PreparedToolCallHistory | null = null;
  let previousHandoffGroups = new Map<string, OrchestrationHandoffGroup>();
  let previousRawTail: StreamItem[] | undefined;
  let cachedTailHandoffs: {
    tail: StreamItem[];
    groupsByHostId: Map<string, OrchestrationHandoffGroup>;
    trailingPending: NotificationItem[];
  } = {
    tail: [],
    groupsByHostId: new Map(),
    trailingPending: [],
  };
  let previousProjectedHead: StreamItem[] = [];

  function reuseOrCreateHandoffGroup(
    items: readonly NotificationItem[],
  ): OrchestrationHandoffGroup {
    const first = items[0]!;
    const latest = items[items.length - 1]!;
    const previous = previousHandoffGroups.get(first.id);
    if (previous && sameHandoffItems(previous.items, items)) {
      return previous;
    }
    return { id: first.id, items, latest };
  }

  function prepareTailHandoffs(tail: StreamItem[]) {
    if (tail === previousRawTail) {
      return cachedTailHandoffs;
    }
    const nextTail: StreamItem[] = [];
    const groupsByHostId = new Map<string, OrchestrationHandoffGroup>();
    let pending: NotificationItem[] = [];

    const flush = () => {
      if (pending.length === 0) return;
      const first = pending[0]!;
      nextTail.push(first);
      if (pending.length >= 2) {
        const group = reuseOrCreateHandoffGroup(pending);
        groupsByHostId.set(group.id, group);
      }
      pending = [];
    };

    for (const item of tail) {
      if (isOrchestrationHandoffItem(item)) {
        pending.push(item);
        continue;
      }
      flush();
      nextTail.push(item);
    }

    const trailingPending = pending;
    if (trailingPending.length > 0) {
      const first = trailingPending[0]!;
      nextTail.push(first);
      if (trailingPending.length >= 2) {
        const group = reuseOrCreateHandoffGroup(trailingPending);
        groupsByHostId.set(group.id, group);
      }
    }

    previousRawTail = tail;
    cachedTailHandoffs = {
      tail: groupsByHostId.size > 0 ? retainItems(cachedTailHandoffs.tail, nextTail) : tail,
      groupsByHostId,
      trailingPending,
    };
    return cachedTailHandoffs;
  }

  function projectHandoffs(input: { tail: StreamItem[]; head: StreamItem[] }) {
    const tailState = prepareTailHandoffs(input.tail);
    if (!input.head.some(isOrchestrationHandoffItem)) {
      previousHandoffGroups = tailState.groupsByHostId;
      return {
        tail: tailState.tail,
        head: input.head,
        handoffGroupsByHostId: tailState.groupsByHostId,
        historyHandoffGroupsByHostId: tailState.groupsByHostId,
      };
    }

    const nextHead: StreamItem[] = [];
    const groupsByHostId = new Map(tailState.groupsByHostId);
    const historyGroupsByHostId = new Map(tailState.groupsByHostId);
    let pending = [...tailState.trailingPending];
    let hostPlacement: "tail" | "head" | null = pending.length > 0 ? "tail" : null;

    const flush = () => {
      if (pending.length === 0) return;
      const first = pending[0]!;
      if (hostPlacement === "head") {
        nextHead.push(first);
      }
      if (pending.length >= 2) {
        const group = reuseOrCreateHandoffGroup(pending);
        groupsByHostId.set(group.id, group);
        if (hostPlacement === "tail") {
          historyGroupsByHostId.set(group.id, group);
        }
      }
      pending = [];
      hostPlacement = null;
    };

    for (const item of input.head) {
      if (isOrchestrationHandoffItem(item)) {
        if (pending.length === 0) hostPlacement = "head";
        pending.push(item);
        continue;
      }
      flush();
      nextHead.push(item);
    }

    flush();
    previousHandoffGroups = groupsByHostId;
    previousProjectedHead = retainItems(previousProjectedHead, nextHead);
    return {
      tail: tailState.tail,
      head: previousProjectedHead,
      handoffGroupsByHostId: groupsByHostId,
      historyHandoffGroupsByHostId: historyGroupsByHostId,
    };
  }

  /**
   * One display row per Markdown block. Each block renders on its own, so a construct
   * that needs context from another block does not resolve: `splitMarkdownBlocks` keeps
   * link reference definitions with the block that uses them, but a reference pointing
   * at a definition several blocks away renders as literal text. Streamed messages
   * always behaved this way; history now matches them.
   */
  function nativeBlocks(item: StreamItem): StreamItem[] {
    if (isTurnSnapshot(item)) return [];
    if (item.kind === "user_message") return [presentUserMessage(item)];
    if (item.kind !== "assistant_message") return [item];
    const cached = blocksBySource.get(item);
    if (cached) return cached;
    const previousSource = liveSources.get(item.id);
    const previous = previousSource && blocksBySource.get(previousSource);
    // Parse only the growing last block on append, as the old live reducer did.
    // Canonical text replacements are parsed afresh instead of joining fragments.
    const isAppend = previousSource && previous && item.text.startsWith(previousSource.text);
    let prefix: AssistantMessageItem[] = [];
    let growingText = item.text;
    if (isAppend) {
      prefix = previous
        .slice(0, -1)
        .map((block, index) =>
          isReusableBlock(block, item, block.id)
            ? block
            : { ...item, id: block.id, blockGroupId: item.id, blockIndex: index, text: block.text },
        );
      growingText =
        previous[previous.length - 1]!.text + item.text.slice(previousSource.text.length);
    }
    const parsed = splitMarkdownBlocks(growingText);
    // Whitespace-only text has no block, and a message still owns exactly one row.
    const textBlocks = parsed.length > 0 || prefix.length > 0 ? parsed : [""];

    const blocks = [...prefix];
    for (const [offset, text] of textBlocks.entries()) {
      const index = prefix.length + offset;
      let blockText = text;
      if (offset === textBlocks.length - 1) {
        // The splitter drops pending blank lines. Keep the complete whitespace
        // suffix for the next delta, including indentation after a newline.
        // Replace any retained suffix so structural blank lines are not doubled.
        const trailingWhitespace = /\s+$/.exec(growingText)?.[0] ?? "";
        blockText = blockText.trimEnd() + trailingWhitespace;
      }
      const existing = previous?.[index];
      const id = `${item.id}:block:${index}`;
      if (existing?.text === blockText && isReusableBlock(existing, item, id)) {
        blocks.push(existing);
        continue;
      }
      blocks.push({
        ...item,
        id,
        blockGroupId: item.id,
        blockIndex: index,
        text: blockText,
      });
    }
    blocksBySource.set(item, blocks);
    return blocks;
  }

  return (source: PresentationInput) => {
    // Group consecutive handoffs against raw source items BEFORE thinking-by-turn merges
    // thoughts or tool-call projection hides ExitPlanMode/plan_approval, so those items
    // still break a handoff run as real substantive activity.
    const handoffProjection = projectHandoffs({
      tail: source.tail,
      head: source.head,
    });
    const input = {
      ...source,
      ...projectThinking({
        tail: handoffProjection.tail,
        head: handoffProjection.head,
      }),
    };
    // Retained history is not reprojected or regrouped on each live text update.
    if (historySource !== input.tail) {
      historyRows = input.tail.flatMap<StreamItem>(nativeBlocks);
      historySource = input.tail;
    }
    const head: StreamItem[] = [];
    const promoted: StreamItem[] = [];
    const nextLiveSources = new Map<string, AssistantMessageItem>();
    for (const item of input.head) {
      const blocks = nativeBlocks(item);
      if (item.kind === "assistant_message") nextLiveSources.set(item.id, item);
      if (item.kind === "assistant_message" && blocks.length > 1) {
        promoted.push(...blocks.slice(0, -1));
        head.push(blocks[blocks.length - 1]!);
      } else {
        head.push(...blocks);
      }
    }
    liveSources = nextLiveSources;
    const nextPromoted = retainItems(promotedRows, promoted);
    if (displayHistory !== historyRows || nextPromoted !== promotedRows) {
      displayTail = historyRows;
      if (nextPromoted.length > 0) displayTail = [...historyRows, ...nextPromoted];
      displayHistory = historyRows;
      promotedRows = nextPromoted;
    }
    if (preparedTail !== displayTail || preparedLevel !== input.level) {
      preparedHistory = prepareToolCallHistory(input.level, displayTail);
      preparedTail = displayTail;
      preparedLevel = input.level;
    }
    const toolProjection = projectToolCallDetailLevel({
      level: input.level,
      tail: displayTail,
      head,
      preparedHistory,
      isTurnActive: input.isTurnActive,
    });
    const historyGroupUpdatesByHostId =
      handoffProjection.historyHandoffGroupsByHostId.size === 0
        ? toolProjection.historyGroupUpdatesByHostId
        : {
            get size() {
              return (
                toolProjection.historyGroupUpdatesByHostId.size +
                handoffProjection.historyHandoffGroupsByHostId.size
              );
            },
            get(id: string) {
              return (
                toolProjection.historyGroupUpdatesByHostId.get(id) ??
                handoffProjection.historyHandoffGroupsByHostId.get(id)
              );
            },
            has(id: string) {
              return (
                toolProjection.historyGroupUpdatesByHostId.has(id) ||
                handoffProjection.historyHandoffGroupsByHostId.has(id)
              );
            },
          };
    return {
      ...toolProjection,
      handoffGroupsByHostId: handoffProjection.handoffGroupsByHostId,
      historyGroupUpdatesByHostId,
    };
  };
}
