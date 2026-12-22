import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { randomUUID } from "expo-crypto";
import { useTranslation } from "react-i18next";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw, Square } from "lucide-react-native";
import { withUnistyles } from "react-native-unistyles";
import type { BotTurn, BotView } from "@ait/protocol/bot/types";
import type { AttachmentMetadata } from "@/attachments/types";
import { FileDropZone } from "@/components/file-drop/file-drop-zone";
import { AssistantMessage, AssistantTurnFooter, UserMessage } from "@/components/message";
import { SyncedLoader } from "@/components/synced-loader";
import { mutedIconColorMapping } from "@/components/ui/icon-button-chrome";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { foregroundIconColorMapping } from "@/components/ui/icon-color";
import { ComposerDock } from "@/composer/dock";
import { MessageInput, type MessageInputRef } from "@/composer/input/input";
import { resolveComposerTrackTailClearance } from "@/composer/pill-styles";
import { ComposerTrackBar } from "@/composer/tracks";
import type { MessagePayload, TextReplacement } from "@/composer/types";
import { useIsCompactFormFactor } from "@/constants/layout";
import { canManageBackgroundTasks } from "@/hosts/background-task-access";
import { useRetainedPanelActive } from "@/hooks/use-retained-panel-active";
import { useSettings } from "@/hooks/use-settings";
import { usePaneContext } from "@/panels/pane-context";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSubagentOpensInSheet } from "@/subagents/opens-in-sheet";
import type { PaseoSubagentRow } from "@/subagents/select";
import { SubagentsTrack } from "@/subagents/track";
import { TURN_LIVENESS_IDLE, type TurnLiveness } from "@/timeline/turn-liveness";
import { confirmDialog } from "@/utils/confirm-dialog";
import { isAbsolutePath } from "@/utils/path";
import { buildWorkspaceTabPersistenceKey, type WorkspaceTabTarget } from "@/workspace-tabs/model";
import { openPreferredWorkspaceTarget } from "@/workspace-tabs/open-beside";
import { BotExecutionPill } from "./bot-composer-controls";
import {
  BotConversationPicker,
  fetchBotConversations,
  useBotConversations,
} from "./bot-conversations";
import { BotPictureDrop, BotPictureTray, encodeBotPictures, useBotPictures } from "./bot-pictures";
import { BotTicketSheet } from "./bot-ticket-sheet";
import { BotTicketsTrack, useBotTicketsSupported } from "./bot-tickets";
import { BotSilentNote, BotWakeHeader, visibleBotMessages } from "./bot-wake";
import { BotLoadingSpinner } from "./loading";
import { botKeys, isBotTurnPending, useBotHistory } from "./queries";
import { closeBotSessionTab } from "./session-tab";
import { botChatStyles as chatStyles, botStyles as styles } from "./styles";

const ThemedSyncedLoader = withUnistyles(SyncedLoader);
const ThemedRotateCcw = withUnistyles(RotateCcw);
const ThemedSquare = withUnistyles(Square);
const INITIAL_TEXT: TextReplacement = { kind: "initial", key: "bot-chat", text: "" };
const NOOP = () => undefined;
const RUNNING_TURN: TurnLiveness = {
  phase: "open",
  turnId: null,
  startedAt: null,
  cancellationRequestId: null,
};
/** How close to the end still counts as reading the newest turn. */
const AT_BOTTOM_THRESHOLD = 80;
/** How many conversations remember where they were read. */
const SCROLL_MEMORY_LIMIT = 64;

/** One message as last sent, kept so that sending it again is the same input to the host. */
interface BotSendAttempt {
  pictureIds: string[];
  message: {
    conversationId: string;
    messageId: string;
    text: string;
    images?: { data: string; mimeType: string }[];
  };
}

interface BotChatScrollState {
  atBottom: boolean;
  offset: number;
}

/**
 * Where each conversation was last read. A retained panel hides with `display: none`, which
 * drops the list's scroll offset, and a tab set over its mount cap remounts the panel outright;
 * both forget component state, so the position has to outlive the component.
 */
const scrollMemory = new Map<string, BotChatScrollState>();

function buildScrollKey(serverId: string, workspaceId: string, conversationId: string): string {
  return `${serverId}\0${workspaceId}\0${conversationId}`;
}

function readScrollMemory(key: string): BotChatScrollState {
  return scrollMemory.get(key) ?? { atBottom: true, offset: 0 };
}

function writeScrollMemory(key: string, state: BotChatScrollState): void {
  // Re-inserting keeps the iteration order least-recently-written first, for eviction.
  scrollMemory.delete(key);
  scrollMemory.set(key, state);
  while (scrollMemory.size > SCROLL_MEMORY_LIMIT) {
    const oldest = scrollMemory.keys().next().value;
    if (oldest === undefined) break;
    scrollMemory.delete(oldest);
  }
}

function scrollListToEnd(target: FlatList<BotTurn>): void {
  // On web, VirtualizedList.scrollToEnd computes an offset from cached cell frames, which reset
  // to 0 while RetainedPanel hides the list with `display: none`. The underlying ScrollView
  // reads the live scrollable node's scrollHeight instead.
  const responder = (
    target as {
      getScrollResponder?: () => { scrollToEnd?: (options?: { animated?: boolean }) => void };
    }
  ).getScrollResponder?.();
  if (
    responder &&
    responder !== (target as unknown) &&
    typeof responder.scrollToEnd === "function"
  ) {
    responder.scrollToEnd({ animated: false });
    return;
  }
  target.scrollToEnd({ animated: false });
}

function getListScrollNode(target: FlatList<BotTurn>): HTMLElement | null {
  const node = (target as { getScrollableNode?: () => unknown }).getScrollableNode?.();
  if (
    node &&
    typeof node === "object" &&
    "scrollTop" in node &&
    "scrollHeight" in node &&
    "clientHeight" in node
  ) {
    return node as HTMLElement;
  }
  return null;
}

/** Drops every remembered position, so one test never starts where another one ended. */
export function resetBotChatScrollMemory(): void {
  scrollMemory.clear();
}

/**
 * Opens a Workspace target from the Bot chat beside it, as a session page opens its children.
 * `pin` keeps a tab whose Agent the Agent directory does not list, such as the Bot's own session.
 */
function useOpenFromBot(serverId: string, workspaceId: string) {
  const { tabId } = usePaneContext();
  const openInSidePane = useSettings((settings) => settings.openInSidePane);
  const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
  return useCallback(
    (target: WorkspaceTabTarget, pin = false) => {
      if (!workspaceKey) return;
      openPreferredWorkspaceTarget({
        workspaceKey,
        target,
        source: "subagents",
        preferences: openInSidePane,
        parentTabId: tabId,
        ...(pin ? { pin } : {}),
      });
    },
    [openInSidePane, tabId, workspaceKey],
  );
}

/**
 * One exchange: the prompt in a user bubble, or for a wake turn the notifications that started
 * it, then the Bot's reply as an assistant message.
 */
function BotExchange({
  turn,
  serverId,
  workspaceId,
  cwd,
  onOpen,
  onOpenTicket,
}: {
  turn: BotTurn;
  serverId: string;
  workspaceId: string;
  cwd: string;
  onOpen: (target: WorkspaceTabTarget) => void;
  onOpenTicket?: (ticketId: string) => void;
}) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const createdAt = useMemo(() => new Date(turn.createdAt), [turn.createdAt]);
  const pending = isBotTurnPending(turn);
  const messages = useMemo(() => visibleBotMessages(turn, pending), [turn, pending]);
  // Pictures are files on the host. The loader would fetch a URL itself, so leave those out.
  const imageSources = useMemo(
    () => turn.images.map((image) => image.path).filter(isAbsolutePath),
    [turn.images],
  );
  const getReply = useCallback(
    () => messages.map((message) => message.text).join("\n\n"),
    [messages],
  );
  return (
    <View testID={`bot-turn-${turn.id}`}>
      {turn.wake ? (
        <BotWakeHeader
          turn={turn}
          workspaceId={workspaceId}
          onOpen={onOpen}
          onOpenTicket={onOpenTicket}
        />
      ) : (
        <UserMessage
          serverId={serverId}
          messageId={turn.messageId}
          message={turn.text}
          imageSources={imageSources}
          timestamp={createdAt.getTime()}
          client={client}
        />
      )}
      {messages.map((message) => (
        <AssistantMessage
          key={message.id}
          message={message.text}
          serverId={serverId}
          client={client}
          workspaceRoot={cwd}
          phase={message.status === "streaming" && pending ? "streaming" : "complete"}
          occurrenceKey={`${turn.id}:${message.id}`}
        />
      ))}
      {(turn.wake || turn.passive) && turn.silent ? (
        <BotSilentNote turnId={turn.id} passive={turn.passive === true} />
      ) : null}
      {pending ? (
        <View style={chatStyles.turnStatus} testID={`bot-turn-status-${turn.id}`}>
          <ThemedSyncedLoader size={14} uniProps={foregroundIconColorMapping} />
          <Text style={chatStyles.turnStatusText}>{t(`bots.status.${turn.status}`)}</Text>
        </View>
      ) : turn.status !== "completed" ? (
        <Text style={chatStyles.turnStatusText}>{t(`bots.status.${turn.status}`)}</Text>
      ) : null}
      {turn.error ? (
        <Text selectable style={styles.error}>
          {turn.error}
        </Text>
      ) : null}
      {messages.length > 0 && !pending ? (
        <View style={chatStyles.turnFooter}>
          <AssistantTurnFooter getContent={getReply} />
        </View>
      ) : null}
    </View>
  );
}

/** Lists the Bot's own session in the subagent pill, as a session page lists its children. */
function BotSessionTrack({
  serverId,
  workspaceId,
  sessionAgentId,
  provider,
  busy,
}: {
  serverId: string;
  workspaceId: string;
  sessionAgentId: string;
  provider: string;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
  const opensInSheet = useSubagentOpensInSheet(workspaceKey);
  const open = useOpenFromBot(serverId, workspaceId);
  const title = t("bots.session");
  const rows = useMemo<PaseoSubagentRow[]>(
    () => [
      {
        kind: "paseo",
        id: sessionAgentId,
        serverId,
        provider,
        title,
        description: null,
        subtitle: null,
        canArchive: false,
        canDetach: false,
        status: busy ? "running" : "idle",
        turn: busy ? RUNNING_TURN : TURN_LIVENESS_IDLE,
        requiresAttention: false,
        createdAt: new Date(0),
      },
    ],
    [busy, provider, serverId, sessionAgentId, title],
  );
  const openSession = useCallback(
    // The session never joins the Agent directory, which would otherwise prune its tab.
    (agentId: string) => open({ kind: "agent", agentId }, true),
    [open],
  );
  return (
    <SubagentsTrack
      serverId={serverId}
      rows={rows}
      onOpenSubagent={openSession}
      onOpenProviderSubagent={NOOP}
      opensInSheet={opensInSheet}
      onArchiveSubagent={NOOP}
    />
  );
}

export function BotChat({
  serverId,
  workspaceId,
  cwd,
  bot,
  interactive,
  onOpenSettings,
}: {
  serverId: string;
  workspaceId: string;
  cwd: string;
  bot: BotView;
  interactive: boolean;
  /** Opens the Bot settings, where its model is chosen; the chat itself never changes it. */
  onOpenSettings?: () => void;
}) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const readOnly = !canManageBackgroundTasks(serverId);
  const sharedContext = useHostFeature(serverId, "workspaceBotSharedContext");
  const compact = useIsCompactFormFactor();
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const input = useRef<MessageInputRef>(null);
  const attempt = useRef<BotSendAttempt | null>(null);
  const picturesSupported = useHostFeature(serverId, "workspaceBotImages");
  const { pictures, saving, add, remove, inputProps } = useBotPictures(picturesSupported);
  const list = useRef<FlatList<BotTurn>>(null);
  const panelActive = useRetainedPanelActive();
  const panelActiveRef = useRef(panelActive);
  const scrollState = useRef<BotChatScrollState>({ atBottom: true, offset: 0 });
  const lastContentHeight = useRef(0);
  // A restore is outstanding: scroll events until it lands are the panel waking up, not a read.
  const pendingRestore = useRef(true);
  const wasInactive = useRef(false);
  const restoreFrame = useRef<number | null>(null);
  // Only an active Bot accepts `open`; otherwise read the builtin conversation if it exists.
  // The access mode is part of the key, so resuming opens the conversation without a remount.
  const writable = !readOnly && bot.state.kind === "active";
  const conversationKey = [
    ...botKeys.conversation(serverId, workspaceId, bot.builtinChannelId),
    writable ? "open" : "read",
  ];
  const conversation = useQuery({
    queryKey: conversationKey,
    enabled: interactive && Boolean(client),
    staleTime: 0,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      if (!client) throw new Error(t("bots.disconnected"));
      if (!writable) {
        // The switcher lists the same conversations, so both reads share one request.
        const conversations = await queryClient.fetchQuery({
          queryKey: botKeys.conversations(serverId, workspaceId, bot.builtinChannelId),
          queryFn: () => fetchBotConversations(client, workspaceId),
          staleTime: 1_000,
        });
        return conversations.find((item) => item.channelId === bot.builtinChannelId) ?? null;
      }
      return (await client.botRequest("bot.conversation.open.request", { workspaceId }))
        .conversation;
    },
  });
  // Another channel's conversation shown read-only, or the built-in one when none is chosen.
  const conversations = useBotConversations(
    serverId,
    workspaceId,
    bot.builtinChannelId,
    interactive,
  );
  const [viewedId, setViewedId] = useState<string | null>(null);
  const viewed = viewedId
    ? (conversations.data?.find((item) => item.id === viewedId) ?? null)
    : null;
  const activeConversationId = viewed?.id ?? conversation.data?.id;
  const history = useBotHistory(serverId, workspaceId, activeConversationId, interactive);
  // One remembered position per conversation, shared with a remount of this panel.
  const scrollKey = buildScrollKey(
    serverId,
    workspaceId,
    activeConversationId ?? bot.builtinChannelId,
  );
  const scrollKeyRef = useRef(scrollKey);
  // Turns to place, or a history read that finished empty: a restore waits for either.
  const contentReady =
    Boolean(activeConversationId) && ((history.data?.length ?? 0) > 0 || !history.isPending);
  const contentReadyRef = useRef(contentReady);
  useLayoutEffect(() => {
    scrollKeyRef.current = scrollKey;
  }, [scrollKey]);
  useLayoutEffect(() => {
    contentReadyRef.current = contentReady;
  }, [contentReady]);
  const applyScrollPosition = useCallback(() => {
    const target = list.current;
    if (!panelActiveRef.current || !target) return;
    if (scrollState.current.atBottom) scrollListToEnd(target);
    else target.scrollToOffset({ offset: scrollState.current.offset, animated: false });
  }, []);
  const cancelRestoreFrame = useCallback(() => {
    if (restoreFrame.current === null) return;
    cancelAnimationFrame(restoreFrame.current);
    restoreFrame.current = null;
  }, []);
  const rememberScrollState = useCallback((key: string, state: BotChatScrollState) => {
    writeScrollMemory(key, state);
    if (scrollKeyRef.current !== key) return;
    scrollState.current = state;
    pendingRestore.current = false;
  }, []);
  /**
   * Restores again on the next frame: a panel returning from `display: none` or switching to a
   * cached conversation can finish laying out after the first offset write. Settling here only
   * happens once this conversation's history is ready and tall enough to reach the saved offset;
   * running out of frame retries only stops polling and keeps the restore pending for later data
   * or content-size updates.
   */
  const canSettleRestore = useCallback(() => {
    if (!contentReadyRef.current) return false;
    const target = list.current;
    if (!target || scrollState.current.atBottom) return true;
    const node = getListScrollNode(target);
    if (!node) return true;
    // After a remount, FlatList may still be rendering batches toward a deep saved offset.
    return node.scrollHeight - node.clientHeight >= scrollState.current.offset - 1;
  }, []);
  const scheduleRestoreFrame = useCallback(
    (remaining = 30) => {
      cancelRestoreFrame();
      restoreFrame.current = requestAnimationFrame(() => {
        restoreFrame.current = null;
        if (!panelActiveRef.current || !pendingRestore.current) return;
        applyScrollPosition();
        if (canSettleRestore()) {
          pendingRestore.current = false;
        } else if (remaining > 1) {
          scheduleRestoreFrame(remaining - 1);
        }
      });
    },
    [applyScrollPosition, cancelRestoreFrame, canSettleRestore],
  );
  // Resume a pending restore once a slow history read finishes after the frame retry budget.
  useLayoutEffect(() => {
    if (!contentReady || !panelActiveRef.current || !pendingRestore.current) return undefined;
    applyScrollPosition();
    if (canSettleRestore()) {
      pendingRestore.current = false;
      return undefined;
    }
    scheduleRestoreFrame();
    return cancelRestoreFrame;
  }, [
    contentReady,
    applyScrollPosition,
    canSettleRestore,
    scheduleRestoreFrame,
    cancelRestoreFrame,
  ]);
  // Leaving a retained panel clears its scroll offset and keeps reporting zero-size scroll
  // events, so hold the read position and put it back on return.
  useLayoutEffect(() => {
    panelActiveRef.current = panelActive;
    if (!panelActive) {
      cancelRestoreFrame();
      wasInactive.current = true;
      pendingRestore.current = true;
      return undefined;
    }
    if (!wasInactive.current) return undefined;
    wasInactive.current = false;
    applyScrollPosition();
    scheduleRestoreFrame();
    return cancelRestoreFrame;
  }, [panelActive, applyScrollPosition, cancelRestoreFrame, scheduleRestoreFrame]);
  // A first mount, a conversation switch and a remount after the tab set dropped this panel all
  // start where this conversation was last read.
  useLayoutEffect(() => {
    scrollState.current = readScrollMemory(scrollKey);
    lastContentHeight.current = 0;
    pendingRestore.current = true;
    if (panelActiveRef.current) scheduleRestoreFrame();
    return cancelRestoreFrame;
  }, [scrollKey, scheduleRestoreFrame, cancelRestoreFrame]);
  const openTarget = useOpenFromBot(serverId, workspaceId);
  // A retired Bot has no tickets to read; older hosts serve none.
  const ticketsShown = useBotTicketsSupported(serverId) && bot.state.kind !== "retired";
  // The sheet stays mounted while it animates closed, then unmounts on dismiss.
  const [ticketSheet, setTicketSheet] = useState<{ id: string; open: boolean } | null>(null);
  const showTicket = useCallback((id: string) => setTicketSheet({ id, open: true }), []);
  const hideTicket = useCallback(
    () => setTicketSheet((sheet) => (sheet ? { ...sheet, open: false } : null)),
    [],
  );
  const openTicket = ticketsShown ? showTicket : undefined;
  const refresh = () => {
    void history.refetch();
  };
  const send = useMutation({
    mutationFn: async (message: { text: string; pictures: AttachmentMetadata[] }) => {
      if (readOnly) throw new Error(t("bots.requestFailed"));
      if (!client || !conversation.data) throw new Error(t("bots.disconnected"));
      if (new TextEncoder().encode(message.text).length > 16 * 1024) {
        throw new Error(t("bots.tooLong"));
      }
      // Keep the receipt identity after a timeout so retrying cannot duplicate input. The encoded
      // pictures stay with it: the host refuses other bytes under the same identity.
      const pictureIds = message.pictures.map((picture) => picture.id);
      if (
        attempt.current?.message.text !== message.text ||
        attempt.current?.message.conversationId !== conversation.data.id ||
        attempt.current?.pictureIds.join("\0") !== pictureIds.join("\0")
      ) {
        const images = await encodeBotPictures(message.pictures, t);
        attempt.current = {
          pictureIds,
          message: {
            conversationId: conversation.data.id,
            messageId: randomUUID(),
            text: message.text,
            // Absent without pictures: hosts that predate them reject the field.
            ...(images ? { images } : {}),
          },
        };
      }
      return client.botRequest("bot.message.send.request", {
        workspaceId,
        ...attempt.current.message,
      });
    },
    onSuccess: ({ turn }, sent) => {
      queryClient.setQueryData<BotTurn[]>(
        botKeys.history(serverId, workspaceId, turn.conversationId),
        (cached = []) =>
          [...cached.filter((item) => item.id !== turn.id), turn].sort(
            (left, right) => left.sequence - right.sequence,
          ),
      );
      input.current?.replaceText("");
      setText("");
      remove(sent.pictures);
      attempt.current = null;
      // The new turn is what the reader wants to see, so follow it to the bottom.
      // Use the turn's own conversation key because the reader may have switched away in flight.
      const turnScrollKey = buildScrollKey(serverId, workspaceId, turn.conversationId);
      const previous =
        scrollKeyRef.current === turnScrollKey
          ? scrollState.current
          : readScrollMemory(turnScrollKey);
      rememberScrollState(turnScrollKey, { atBottom: true, offset: previous.offset });
      refresh();
    },
  });
  // A second press can arrive before the pending state renders, and encoding pictures delays the
  // identity that would mark it as a duplicate. Reopens with the render that shows the outcome.
  // A layout effect, so it runs with that render's commit and never after a later press.
  const sending = useRef(false);
  useLayoutEffect(() => {
    if (!send.isPending) sending.current = false;
  });
  const removePictures = (removed: AttachmentMetadata[]) => {
    // The failed message can never be sent again as it was; release its encoded pictures.
    if (removed.some((picture) => attempt.current?.pictureIds.includes(picture.id))) {
      attempt.current = null;
    }
    remove(removed);
  };
  const reset = useMutation({
    mutationFn: async () => {
      if (readOnly) throw new Error(t("bots.requestFailed"));
      if (!client || !conversation.data) throw new Error(t("bots.disconnected"));
      const confirmed = await confirmDialog({
        title: t("bots.reset"),
        message: sharedContext ? t("bots.resetSharedConfirm") : t("bots.resetConfirm"),
        confirmLabel: t("bots.reset"),
        cancelLabel: t("common.actions.cancel"),
      });
      if (!confirmed) return null;
      return (
        await (sharedContext
          ? client.botRequest("bot.context.reset.request", { workspaceId })
          : client.botRequest("bot.conversation.reset.request", {
              workspaceId,
              conversationId: conversation.data.id,
            }))
      ).conversation;
    },
    onSuccess: (updated) => {
      if (updated) {
        rememberScrollState(buildScrollKey(serverId, workspaceId, updated.id), {
          atBottom: true,
          offset: 0,
        });
        queryClient.setQueryData(conversationKey, updated);
        if (sharedContext) {
          void queryClient.invalidateQueries({
            queryKey: botKeys.conversations(serverId, workspaceId, bot.builtinChannelId),
          });
          // Reset changes generations and pending turns in every source conversation.
          void queryClient.invalidateQueries({
            queryKey: botKeys.histories(serverId, workspaceId),
          });
        }
        refresh();
      }
    },
  });
  const turns = history.data ?? [];
  const pendingTurn = turns.find(isBotTurnPending);
  const busy = Boolean(pendingTurn);
  const cancel = useMutation({
    mutationFn: async (turnId: string) => {
      if (readOnly) throw new Error(t("bots.requestFailed"));
      if (!client) throw new Error(t("bots.disconnected"));
      await client.botRequest("bot.turn.cancel.request", { workspaceId, turnId });
    },
    onSuccess: refresh,
  });
  const disabled =
    !interactive ||
    !writable ||
    !conversation.data ||
    conversation.isPlaceholderData ||
    reset.isPending;
  // A turn creates the hidden session when it starts running, and a reset rotates it, so only a
  // started turn of the current generation proves the published session exists.
  const sessionStarted = turns.some(
    (turn) => turn.generation === conversation.data?.generation && turn.status !== "queued",
  );
  const sessionAgentId = sessionStarted ? conversation.data?.sessionAgentId : undefined;
  // A reset retires the published session; its open tab could only show a load error.
  const publishedSession = conversation.data?.sessionAgentId;
  const previousSession = useRef(publishedSession);
  useEffect(() => {
    if (!publishedSession) return;
    if (previousSession.current && previousSession.current !== publishedSession) {
      closeBotSessionTab(serverId, workspaceId, previousSession.current);
    }
    previousSession.current = publishedSession;
  }, [publishedSession, serverId, workspaceId]);
  const conversationPicker = (
    <BotConversationPicker
      conversations={conversations.data ?? []}
      builtinChannelId={bot.builtinChannelId}
      value={viewed ? viewed.id : null}
      onChange={(id) => {
        // The switched-to conversation brings its own remembered position.
        setViewedId(id);
      }}
    />
  );
  const handleSubmit = (payload: MessagePayload) => {
    if (sending.current || (!payload.text.trim() && pictures.length === 0)) return;
    sending.current = true;
    send.mutate({ text: payload.text, pictures });
  };
  const errors = [
    conversation.error,
    conversations.error,
    history.error,
    send.error,
    reset.error,
    cancel.error,
  ].filter(Boolean);
  const shownSession = viewed ? undefined : sessionAgentId;
  const trackShown = Boolean(shownSession) || ticketsShown;
  const paddingBottom = trackShown ? resolveComposerTrackTailClearance(compact) : undefined;
  const content = (
    <View style={chatStyles.transcript}>
      {conversation.isPending && !conversation.data && bot.state.kind !== "retired" ? (
        <BotLoadingSpinner />
      ) : null}
      <FlatList
        ref={list}
        data={turns}
        keyExtractor={(turn) => turn.id}
        contentContainerStyle={[chatStyles.listContent, paddingBottom ? { paddingBottom } : null]}
        renderItem={({ item }) => (
          <BotExchange
            turn={item}
            serverId={serverId}
            workspaceId={workspaceId}
            cwd={cwd}
            onOpen={openTarget}
            onOpenTicket={openTicket}
          />
        )}
        ListEmptyComponent={
          <View style={chatStyles.emptyChat}>
            <Text style={styles.hint}>{t("bots.emptyChat")}</Text>
          </View>
        }
        onScroll={({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
          // A hidden panel and a list that has not laid out yet report resets and zero sizes
          // that would otherwise overwrite the position to come back to.
          if (!panelActiveRef.current || pendingRestore.current) return;
          const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
          if (layoutMeasurement.height <= 0 || contentSize.height <= 0) return;
          const offset = Math.max(0, contentOffset.y);
          const grew =
            lastContentHeight.current > 0 && contentSize.height > lastContentHeight.current + 1;
          lastContentHeight.current = contentSize.height;
          // While following the bottom, a new batch growing the list fires a scroll event at the
          // old offset before onContentSizeChange catches up; don't mistake that for scrolling up.
          if (scrollState.current.atBottom && grew && offset >= scrollState.current.offset - 1) {
            return;
          }
          const next = {
            atBottom: contentSize.height - layoutMeasurement.height - offset < AT_BOTTOM_THRESHOLD,
            offset,
          };
          scrollState.current = next;
          writeScrollMemory(scrollKey, next);
        }}
        scrollEventThrottle={16}
        onContentSizeChange={(_width, height) => {
          if (!panelActiveRef.current || height <= 0) return;
          if (pendingRestore.current) {
            applyScrollPosition();
            if (canSettleRestore()) {
              cancelRestoreFrame();
              pendingRestore.current = false;
            } else if (restoreFrame.current === null) {
              scheduleRestoreFrame();
            }
            return;
          }
          if (scrollState.current.atBottom && list.current) scrollListToEnd(list.current);
        }}
      />
      {trackShown ? (
        <ComposerTrackBar>
          {shownSession ? (
            <BotSessionTrack
              serverId={serverId}
              workspaceId={workspaceId}
              sessionAgentId={shownSession}
              provider={bot.execution.provider}
              busy={busy}
            />
          ) : null}
          {ticketsShown ? (
            <BotTicketsTrack
              serverId={serverId}
              workspaceId={workspaceId}
              bot={bot}
              interactive={interactive}
              onOpenTicket={showTicket}
            />
          ) : null}
        </ComposerTrackBar>
      ) : null}
      {ticketsShown && ticketSheet ? (
        <BotTicketSheet
          // Another task opened while this one animates closed starts with its own state.
          key={ticketSheet.id}
          serverId={serverId}
          workspaceId={workspaceId}
          ticketId={ticketSheet.id}
          visible={ticketSheet.open}
          readOnly={readOnly}
          onClose={hideTicket}
          onDismiss={() => setTicketSheet(null)}
          onOpenAgent={(agentId) => {
            hideTicket();
            openTarget({ kind: "agent", agentId });
          }}
        />
      ) : null}
    </View>
  );
  const showInput = !readOnly && !viewed;
  const composer = (
    <View style={chatStyles.composerRail}>
      {showInput ? null : conversationPicker}
      {errors.map((error, index) => (
        <Text key={index} style={styles.error} accessibilityRole="alert">
          {error?.message}
        </Text>
      ))}
      {showInput ? (
        <MessageInput
          ref={input}
          // Read when the input mounts, so text returns with the pictures after a look at another
          // conversation. The editor owns the text from then on.
          value={text}
          onChangeText={setText}
          onSubmit={handleSubmit}
          submitButtonTestID="bot-message-send"
          isSubmitDisabled={
            disabled || (!text.trim() && pictures.length === 0) || send.isPending || saving
          }
          isSubmitLoading={send.isPending}
          // The message stays until the host accepts it, so a failed send can be retried as is.
          preserveHeightOnSubmit
          {...inputProps}
          attachmentSlot={
            pictures.length > 0 ? (
              <BotPictureTray
                pictures={pictures}
                disabled={send.isPending}
                onRemove={removePictures}
              />
            ) : null
          }
          cwd={cwd}
          client={client}
          placeholder={t("bots.message")}
          disabled={disabled || send.isPending}
          isAgentRunning={busy}
          // A turn sent while another runs waits its turn on the host, so sending never blocks.
          defaultSendBehavior="interrupt"
          textReplacement={INITIAL_TEXT}
          leftContent={
            <View style={chatStyles.composerControls} testID="bot-composer-controls">
              <BotExecutionPill
                serverId={serverId}
                cwd={cwd}
                bot={bot}
                enabled={interactive}
                onOpenSettings={onOpenSettings}
              />
              {conversationPicker}
            </View>
          }
          beforeVoiceContent={
            <ToolbarButton
              label={t("bots.reset")}
              onPress={() => reset.mutate()}
              disabled={disabled || busy || send.isPending}
              testID="bot-reset"
            >
              <ThemedRotateCcw size={14} uniProps={mutedIconColorMapping} />
            </ToolbarButton>
          }
          activeActionContent={
            pendingTurn ? (
              <ToolbarButton
                label={t("bots.cancel")}
                onPress={() => cancel.mutate(pendingTurn.id)}
                disabled={cancel.isPending}
                testID="bot-cancel"
              >
                <ThemedSquare size={14} uniProps={mutedIconColorMapping} />
              </ToolbarButton>
            ) : null
          }
        />
      ) : null}
    </View>
  );
  return (
    <View style={styles.root} testID="bot-chat">
      <FileDropZone style={styles.root} disabled={!picturesSupported || !showInput}>
        <BotPictureDrop disabled={disabled || send.isPending} onAdd={add} />
        <ComposerDock>{[content, composer]}</ComposerDock>
      </FileDropZone>
    </View>
  );
}
