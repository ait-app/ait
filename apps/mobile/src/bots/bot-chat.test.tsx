// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { FlatListProps } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotTurn, BotView } from "@ait/protocol/bot/types";
import { garbageCollectAttachments } from "@/attachments/service";
import { __setAttachmentStoreForTests } from "@/attachments/store";
import type { AttachmentMetadata, AttachmentStore } from "@/attachments/types";
import type { FileDropSink } from "@/components/file-drop/types";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { BotChat, resetBotChatScrollMemory } from "./bot-chat";
import { botKeys } from "./queries";

const { botRequest, closeBotSessionTab, openPreferredWorkspaceTarget, tickets, sharedContext } =
  vi.hoisted(() => ({
    tickets: { current: false },
    sharedContext: { current: false },
    botRequest: vi.fn(),
    closeBotSessionTab: vi.fn(),
    openPreferredWorkspaceTarget: vi.fn(),
  }));
const pictures = vi.hoisted(() => ({
  supported: false,
  sink: null as unknown,
  dropDisabled: false,
  pick: vi.fn(),
  toastError: vi.fn(),
}));
// The Bot's list is a FlatList whose scroll position the chat has to remember across tab
// switches and remounts; this stand-in renders its turns and records the calls it receives.
const scrollHarness = vi.hoisted(() => ({
  listProps: null as unknown,
  scrollToEnd: vi.fn(),
  responderScrollToEnd: vi.fn(),
  useResponder: false,
  scrollToOffset: vi.fn(),
}));
vi.mock("react-native", async (importOriginal) => {
  const native = await importOriginal<typeof import("react-native")>();
  const { createElement, forwardRef, useImperativeHandle } = await import("react");
  const HarnessFlatList = forwardRef(function HarnessFlatList(
    props: FlatListProps<BotTurn>,
    ref: React.Ref<unknown>,
  ) {
    scrollHarness.listProps = props;
    useImperativeHandle(
      ref,
      () => ({
        scrollToEnd: scrollHarness.scrollToEnd,
        scrollToOffset: scrollHarness.scrollToOffset,
        getScrollResponder: () =>
          scrollHarness.useResponder ? { scrollToEnd: scrollHarness.responderScrollToEnd } : null,
      }),
      [],
    );
    const data = Array.from(props.data ?? []);
    return createElement(
      "div",
      { "data-testid": "bot-turn-list" },
      data.length === 0
        ? (props.ListEmptyComponent as React.ReactNode)
        : data.map((item, index) =>
            createElement(
              "div",
              { key: props.keyExtractor?.(item, index) ?? index },
              props.renderItem?.({ item, index, separators: {} as never }),
            ),
          ),
    );
  });
  return { ...native, FlatList: HarnessFlatList };
});
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    (feature === "workspaceBotSharedContext" && sharedContext.current) ||
    (feature === "workspaceBotImages" && pictures.supported),
}));
// Stands in for the platform's bitmap codec: half a byte of base64 a pixel, whatever the format.
vi.mock("@/attachments/image-send-codec", () => ({
  openSendImage: vi.fn(async () => ({
    width: 4000,
    height: 3000,
    encode: async ({ width, height }: { width: number; height: number }, mimeType: string) => ({
      data: "R".repeat(Math.floor((width * height) / 8) * 4),
      mimeType,
    }),
    release: () => undefined,
  })),
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: pictures.toastError }) }));
vi.mock("@/hooks/use-image-attachment-picker", () => ({
  useImageAttachmentPicker: () => ({ pickImages: pictures.pick, takePhoto: vi.fn() }),
}));
vi.mock("@/components/attachment-lightbox", () => ({ AttachmentLightbox: () => null }));
vi.mock("@/components/attachment-pill", () => ({
  AttachmentPill: ({
    children,
    onRemove,
    disabled,
    testID,
  }: {
    children: React.ReactNode;
    onRemove: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button data-testid={testID} disabled={disabled} onClick={onRemove}>
      {children}
    </button>
  ),
  AttachmentThumbnail: ({ metadata }: { metadata: AttachmentMetadata }) => (
    <span>{metadata.id}</span>
  ),
}));
vi.mock("@/components/file-drop/file-drop-zone", () => ({
  FileDropZone: ({ children, disabled }: { children: React.ReactNode; disabled?: boolean }) => (
    <div data-testid="bot-drop-zone" data-disabled={disabled}>
      {children}
    </div>
  ),
}));
vi.mock("@/components/file-drop/use-file-drop", () => ({
  useFileDrop: (sink: FileDropSink, options?: { disabled?: boolean }) => {
    pictures.sink = sink;
    pictures.dropDisabled = options?.disabled ?? false;
  },
}));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => ({ botRequest }) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => undefined },
}));
vi.mock("./styles", () => ({ botStyles: {}, botChatStyles: {}, botTicketStyles: {} }));
vi.mock("./bot-tickets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./bot-tickets")>()),
  useBotTicketsSupported: () => tickets.current,
}));
vi.mock("./bot-ticket-sheet", () => ({
  BotTicketSheet: ({
    ticketId,
    visible,
    readOnly,
    onClose,
    onDismiss,
  }: {
    ticketId: string;
    visible: boolean;
    readOnly: boolean;
    onClose: () => void;
    onDismiss: () => void;
  }) => (
    <div
      data-testid="bot-ticket-sheet"
      data-ticket={ticketId}
      data-visible={visible}
      data-read-only={readOnly}
    >
      <button data-testid="bot-ticket-sheet-close" onClick={onClose} />
      <button data-testid="bot-ticket-sheet-dismiss" onClick={onDismiss} />
    </div>
  ),
}));
vi.mock("./loading", () => ({ BotLoadingSpinner: () => null }));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    value,
    options,
    onChange,
    testID,
  }: {
    value: string;
    options: { id: string; label: string }[];
    onChange: (value: string) => void;
    testID: string;
  }) => (
    <select data-testid={testID} value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("./session-tab", () => ({ closeBotSessionTab }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: [
      {
        provider: "codex",
        enabled: true,
        status: "ready",
        models: [
          { provider: "codex", id: "gpt-a", label: "A", isDefault: true },
          { provider: "codex", id: "gpt-b", label: "B" },
        ],
      },
    ],
    isLoading: false,
    isRefreshing: false,
    refresh: vi.fn(),
  }),
}));
vi.mock("@/components/provider-icons", () => ({ getProviderIcon: () => () => null }));
vi.mock("@/composer/agent-controls/control", () => ({
  AgentControlTrigger: React.forwardRef(function AgentControlTrigger(
    {
      value,
      onPress,
      disabled,
      testID,
    }: { value?: string; onPress: () => void; disabled?: boolean; testID: string },
    _ref: React.Ref<unknown>,
  ) {
    return (
      <button data-testid={testID} disabled={disabled} onClick={onPress}>
        {value}
      </button>
    );
  }),
}));
vi.mock("@/components/ui/combobox", () => ({
  Combobox: ({
    options,
    value,
    onSelect,
  }: {
    options: { id: string; label: string }[];
    value: string;
    onSelect: (id: string) => void;
  }) => (
    <select
      data-testid="bot-conversation-options"
      value={value}
      onChange={(event) => onSelect(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => true) }));
vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <span>{text}</span>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children: React.ReactNode;
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/message", () => ({
  UserMessage: ({ message, imageSources }: { message: string; imageSources: string[] }) => (
    <p data-testid="user-message" data-images={imageSources.join(",")}>
      {message}
    </p>
  ),
  AssistantMessage: ({ message }: { message: string }) => (
    <p data-testid="assistant-message">{message}</p>
  ),
  AssistantTurnFooter: () => null,
}));
vi.mock("@/components/synced-loader", () => ({ SyncedLoader: () => null }));
vi.mock("@/components/ui/icon-button-chrome", () => ({ mutedIconColorMapping: () => ({}) }));
vi.mock("@/components/ui/pane-content-toolbar", () => ({
  ToolbarButton: ({
    label,
    onPress,
    disabled,
    testID,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button data-testid={testID} disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("@/composer/dock", () => ({
  ComposerDock: ({ children }: { children: React.ReactNode[] }) => <div>{children}</div>,
}));
vi.mock("@/composer/pill-styles", () => ({ resolveComposerTrackTailClearance: () => 40 }));
vi.mock("@/composer/tracks", () => ({
  ComposerTrackBar: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ComposerTrackPill: ({ testID, children }: { testID: string; children: React.ReactNode }) => (
    <div data-testid={testID}>{children}</div>
  ),
  ComposerTrackRow: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/hooks/use-settings", () => ({ useSettings: () => undefined }));
vi.mock("@/panels/pane-context", () => ({ usePaneContext: () => ({ tabId: "bot" }) }));
vi.mock("@/subagents/opens-in-sheet", () => ({ useSubagentOpensInSheet: () => () => false }));
vi.mock("@/workspace-tabs/model", () => ({ buildWorkspaceTabPersistenceKey: () => "workspace" }));
vi.mock("@/workspace-tabs/open-beside", () => ({ openPreferredWorkspaceTarget }));
vi.mock("@/subagents/track", () => ({
  SubagentsTrack: ({
    rows,
    onOpenSubagent,
  }: {
    rows: { id: string; title: string; status: string }[];
    onOpenSubagent: (id: string) => void;
  }) =>
    rows.map((row) => (
      <button
        key={row.id}
        data-testid={`subagent-${row.id}`}
        data-status={row.status}
        onClick={() => onOpenSubagent(row.id)}
      >
        {row.title}
      </button>
    )),
}));
vi.mock("@/composer/input/input", () => ({
  MessageInput: React.forwardRef(function MessageInput(
    {
      value,
      onChangeText,
      onSubmit,
      disabled,
      isSubmitDisabled,
      submitButtonTestID,
      leftContent,
      beforeVoiceContent,
      activeActionContent,
      attachments,
      attachmentMenuItems,
      attachmentSlot,
      onAddImages,
    }: {
      value: string;
      attachments: unknown[];
      attachmentMenuItems: { id: string; onSelect: () => void }[];
      attachmentSlot?: React.ReactNode;
      onAddImages?: (images: AttachmentMetadata[]) => void;
      onChangeText: (text: string) => void;
      onSubmit: (payload: { text: string; attachments: unknown[]; cwd: string }) => void;
      disabled?: boolean;
      isSubmitDisabled?: boolean;
      submitButtonTestID: string;
      leftContent: React.ReactNode;
      beforeVoiceContent: React.ReactNode;
      activeActionContent: React.ReactNode;
    },
    ref: React.Ref<{ replaceText: (text: string) => void }>,
  ) {
    const area = React.useRef<HTMLTextAreaElement>(null);
    React.useImperativeHandle(ref, () => ({
      replaceText: (text: string) => {
        if (area.current) area.current.value = text;
      },
    }));
    return (
      <div>
        <textarea
          ref={area}
          data-testid="bot-message-input"
          defaultValue={value}
          disabled={disabled}
          onChange={(event) => onChangeText(event.target.value)}
        />
        <button
          data-testid={submitButtonTestID}
          disabled={isSubmitDisabled}
          onClick={() => onSubmit({ text: area.current?.value ?? "", attachments, cwd: "/w" })}
        />
        {attachmentSlot}
        {attachmentMenuItems.map((item) => (
          <button key={item.id} data-testid={`attach-${item.id}`} onClick={item.onSelect} />
        ))}
        {onAddImages ? <i data-testid="bot-accepts-paste" /> : null}
        {leftContent}
        {beforeVoiceContent}
        {activeActionContent}
      </div>
    );
  }),
}));

const bot: BotView = {
  workspaceId: "workspace",
  execution: { provider: "codex", model: null, modeId: null, thinking: null },
  builtinChannelId: "22222222-2222-4222-8222-222222222222",
  state: { kind: "active" },
  createdAt: "2026-10-12",
};
const sessionAgentId = "88888888-8888-4888-8888-888888888888";
const conversation = {
  sessionAgentId,
  id: "33333333-3333-4333-8333-333333333333",
  channelId: bot.builtinChannelId,
  peer: "owner",
  sender: "owner",
  thread: null,
  generation: 1,
  nextSequence: 1,
};
function pausedBot(reason: "user" | "directory_missing"): BotView {
  return { ...bot, state: { kind: "paused", reason } };
}
const receipt: BotTurn = {
  id: "44444444-4444-4444-8444-444444444444",
  conversationId: conversation.id,
  messageId: "message",
  sequence: 1,
  generation: 1,
  text: "hello",
  images: [],
  replyTo: null,
  reply: "reply",
  messages: [{ id: "reply", text: "reply", status: "completed" }],
  pendingPermissions: [],
  status: "completed",
  delivery: "delivered",
  error: null,
  createdAt: "2026-10-12",
};
let queryClient: QueryClient;

function renderChat({ bot: view = bot, serverId = "host", active = true } = {}) {
  return render(
    <QueryClientProvider client={queryClient}>
      <RetainedPanelActivity active={active}>
        <BotChat serverId={serverId} workspaceId="workspace" cwd="/w" bot={view} interactive />
      </RetainedPanelActivity>
    </QueryClientProvider>,
  );
}

/** Renders the chat inside a retained panel, as the workspace tab host does. */
function chatTree({
  bot: view = bot,
  serverId = "host",
  active = true,
}: { bot?: BotView; serverId?: string; active?: boolean } = {}) {
  return (
    <QueryClientProvider client={queryClient}>
      <RetainedPanelActivity active={active}>
        <BotChat serverId={serverId} workspaceId="workspace" cwd="/w" bot={view} interactive />
      </RetainedPanelActivity>
    </QueryClientProvider>
  );
}

function listProps(): FlatListProps<BotTurn> {
  if (!scrollHarness.listProps) throw new Error("FlatList is not mounted");
  return scrollHarness.listProps as FlatListProps<BotTurn>;
}

/** Reports a scroll event, as the list would once it has measured its content. */
function scrollList(offset: number, size: { content?: number; viewport?: number } = {}) {
  const contentHeight = size.content ?? 1200;
  const viewportHeight = size.viewport ?? 400;
  act(() => {
    listProps().onScroll?.({
      nativeEvent: {
        contentOffset: { x: 0, y: offset },
        contentSize: { width: 400, height: contentHeight },
        layoutMeasurement: { width: 400, height: viewportHeight },
      },
    } as never);
  });
}

/** Announces a content size, as the list does after its turns measure. */
function measureContent(height = 1200) {
  act(() => {
    listProps().onContentSizeChange?.(400, height);
  });
}

/** Waits two frames so every restore frame scheduled before it has run. */
async function settleFrames() {
  for (let frame = 0; frame < 2; frame += 1) {
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  }
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  botRequest.mockReset();
  openPreferredWorkspaceTarget.mockReset();
  closeBotSessionTab.mockReset();
  resetBotChatScrollMemory();
  scrollHarness.listProps = null;
  scrollHarness.scrollToEnd.mockClear();
  scrollHarness.responderScrollToEnd.mockClear();
  scrollHarness.useResponder = false;
  scrollHarness.scrollToOffset.mockClear();
  tickets.current = false;
  sharedContext.current = false;
  pictures.supported = false;
  pictures.sink = null;
  pictures.pick.mockReset();
  pictures.toastError.mockReset();
});
afterEach(() => {
  cleanup();
  __setAttachmentStoreForTests(null);
  queryClient.clear();
});

describe("Bot input receipts", () => {
  it("reads a shared Bot conversation without opening it or exposing write actions", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.conversation.list.request") return { conversations: [conversation] };
      if (method === "bot.history.get.request")
        return { turns: [{ ...receipt, status: "running" }], nextSequence: 1 };
      throw new Error(`Unexpected write: ${method}`);
    });
    render(
      <QueryClientProvider client={queryClient}>
        <BotChat serverId="shared:grant" workspaceId="workspace" cwd="/w" bot={bot} interactive />
      </QueryClientProvider>,
    );

    await screen.findByText("reply");
    expect(screen.queryByTestId("bot-message-input")).toBeNull();
    expect(screen.queryByTestId("bot-message-send")).toBeNull();
    expect(screen.queryByText("bots.cancel")).toBeNull();
    expect(screen.queryByText("bots.reset")).toBeNull();
    expect(botRequest.mock.calls.map(([method]) => method)).toEqual([
      "bot.conversation.list.request",
      "bot.history.get.request",
    ]);
  });

  it("keeps text and reuses message identity after a lost acceptance response", async () => {
    let sends = 0;
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.conversation.open.request") return { conversation };
      if (method === "bot.history.get.request") return { turns: [], nextSequence: null };
      if (method === "bot.message.send.request") {
        if (++sends === 1) throw new Error("Response lost");
        return { turn: receipt, accepted: true, duplicate: true };
      }
      throw new Error(`Unexpected ${method}`);
    });
    render(
      <QueryClientProvider client={queryClient}>
        <BotChat serverId="host" workspaceId="workspace" cwd="/w" bot={bot} interactive />
      </QueryClientProvider>,
    );
    const input = screen.getByTestId("bot-message-input") as HTMLTextAreaElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.click(screen.getByTestId("bot-message-send"));
    await screen.findByText("Response lost");
    expect(input.value).toBe("hello");
    fireEvent.click(screen.getByTestId("bot-message-send"));
    await waitFor(() =>
      expect((screen.getByTestId("bot-message-input") as HTMLTextAreaElement).value).toBe(""),
    );
    const sent = botRequest.mock.calls.filter(([method]) => method === "bot.message.send.request");
    expect(sent).toHaveLength(2);
    expect(sent[0][1]).toEqual(sent[1][1]);
    expect(screen.getAllByText("reply")).toHaveLength(1);
  });
  it("reads paused history from an empty cache without opening the conversation", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.conversation.list.request") return { conversations: [conversation] };
      if (method === "bot.history.get.request") return { turns: [receipt], nextSequence: 1 };
      throw new Error(`Unexpected ${method}`);
    });
    renderChat({ bot: pausedBot("user") });
    await screen.findByText("reply");
    expect((screen.getByTestId("bot-message-input") as HTMLTextAreaElement).disabled).toBe(true);
    expect(botRequest.mock.calls.map(([method]) => method)).toEqual([
      "bot.conversation.list.request",
      "bot.history.get.request",
    ]);
  });

  it("reads a fresh conversation when the Bot is replaced", async () => {
    const replacement: BotView = {
      ...bot,
      builtinChannelId: "66666666-6666-4666-8666-666666666666",
    };
    const replacementConversation = {
      ...conversation,
      id: "77777777-7777-4777-8777-777777777777",
      channelId: replacement.builtinChannelId,
    };
    let current = conversation;
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.conversation.open.request") return { conversation: current };
      if (method === "bot.history.get.request") return { turns: [], nextSequence: null };
      throw new Error(`Unexpected ${method}`);
    });
    const { rerender } = renderChat({});
    await waitFor(() =>
      expect(screen.getByTestId("bot-message-input")).toHaveProperty("disabled", false),
    );
    current = replacementConversation;
    rerender(
      <QueryClientProvider client={queryClient}>
        <BotChat serverId="host" workspaceId="workspace" cwd="/w" bot={replacement} interactive />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(
        botRequest.mock.calls.filter(([method]) => method === "bot.conversation.open.request"),
      ).toHaveLength(2),
    );
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith(
        "bot.history.get.request",
        expect.objectContaining({ conversationId: replacementConversation.id }),
      ),
    );
  });

  it("sends messages with workspaceId and shows cancellation reasons", async () => {
    const cancelled: BotTurn = {
      ...receipt,
      id: "55555555-5555-4555-8555-555555555555",
      sequence: 0,
      status: "cancelled",
      reply: null,
      messages: [],
      error: "Workspace directory missing; Bot paused",
    };
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.conversation.open.request") return { conversation };
      if (method === "bot.history.get.request") return { turns: [cancelled], nextSequence: null };
      if (method === "bot.message.send.request")
        return { turn: receipt, accepted: true, duplicate: false };
      throw new Error(`Unexpected ${method}`);
    });
    renderChat({});
    expect(await screen.findByText("Workspace directory missing; Bot paused")).toBeTruthy();
    const input = screen.getByTestId("bot-message-input") as HTMLTextAreaElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.click(screen.getByTestId("bot-message-send"));
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith("bot.message.send.request", {
        workspaceId: "workspace",
        conversationId: conversation.id,
        messageId: expect.any(String),
        text: "hello",
      }),
    );
  });
});

describe("Bot pictures", () => {
  const MIB = 1024 * 1024;
  let encoded: Map<string, string>;
  let deleted: string[];
  let store: AttachmentStore;

  function picture(id: string, data = `${id}Data`, mimeType = "image/png"): AttachmentMetadata {
    encoded.set(id, data);
    return { id, mimeType, storageType: "web-indexeddb", storageKey: id, createdAt: 1 };
  }

  function drop(...added: AttachmentMetadata[]) {
    act(() => (pictures.sink as FileDropSink).onFiles(added));
  }

  function sends() {
    return botRequest.mock.calls
      .filter(([method]) => method === "bot.message.send.request")
      .map(([, params]) => params);
  }

  async function openChat(send: () => Promise<unknown> = async () => ({ turn: receipt })) {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.conversation.open.request") return { conversation };
      if (method === "bot.history.get.request") return { turns: [], nextSequence: null };
      if (method === "bot.message.send.request") return send();
      throw new Error(`Unexpected ${method}`);
    });
    renderChat({});
    await waitFor(() =>
      expect(screen.getByTestId("bot-message-input")).toHaveProperty("disabled", false),
    );
  }

  beforeEach(() => {
    pictures.supported = true;
    encoded = new Map();
    deleted = [];
    store = {
      storageType: "web-indexeddb",
      save: async ({ fileName, mimeType }) => picture(fileName ?? "saved", undefined, mimeType),
      encodeBase64: async ({ attachment }) => encoded.get(attachment.id) ?? "",
      resolvePreviewUrl: async ({ attachment }) => `blob:${attachment.id}`,
      delete: async ({ attachment }) => {
        deleted.push(attachment.id);
      },
      garbageCollect: async () => undefined,
    };
    __setAttachmentStoreForTests(store);
  });

  it("sends pictures alone and clears them once the host accepts the message", async () => {
    await openChat();
    expect(screen.getByTestId("bot-message-send")).toHaveProperty("disabled", true);
    pictures.pick.mockResolvedValue([
      { source: { kind: "blob", blob: new Blob(["a"]) }, mimeType: "image/png", fileName: "a" },
    ]);
    fireEvent.click(screen.getByTestId("attach-image"));
    expect((await screen.findByTestId("bot-picture")).textContent).toBe("a");
    await waitFor(() =>
      expect(screen.getByTestId("bot-message-send")).toHaveProperty("disabled", false),
    );
    fireEvent.click(screen.getByTestId("bot-message-send"));
    await waitFor(() => expect(screen.queryByTestId("bot-pictures")).toBeNull());
    expect(sends()).toEqual([
      {
        workspaceId: "workspace",
        conversationId: conversation.id,
        messageId: expect.any(String),
        text: "",
        images: [{ data: "aData", mimeType: "image/png" }],
      },
    ]);
    expect(deleted).toEqual(["a"]);
  });

  it("keeps the message after a failure, and changes its identity only with its pictures", async () => {
    await openChat(async () => {
      throw new Error("Response lost");
    });
    drop(picture("a"), picture("b"));
    const input = screen.getByTestId("bot-message-input") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "hello" } });
    const send = async (count: number) => {
      fireEvent.click(screen.getByTestId("bot-message-send"));
      await waitFor(() => expect(sends()).toHaveLength(count));
      await screen.findByText("Response lost");
    };
    await send(1);
    // Encoding again would send these bytes, which the host refuses under the same identity.
    encoded.set("a", "aEncodedAgain");
    expect(input.value).toBe("hello");
    expect(screen.getAllByTestId("bot-picture")).toHaveLength(2);
    await send(2);
    fireEvent.click(screen.getAllByTestId("bot-picture")[0]);
    await send(3);
    const [first, retry, changed] = sends();
    expect(first.images).toEqual([
      { data: "aData", mimeType: "image/png" },
      { data: "bData", mimeType: "image/png" },
    ]);
    expect(retry).toEqual(first);
    expect(changed.images).toEqual([{ data: "bData", mimeType: "image/png" }]);
    expect(changed.messageId).not.toBe(first.messageId);
  });

  /** The header of a PNG with more pixels than the encoder may decode. */
  function hugePng(): string {
    // Image data right after the header marks it as a still rather than an animation.
    const png = Buffer.alloc(42);
    png.write("89504e470d0a1a0a0000000d49484452", 0, "hex");
    png.writeUInt32BE(12_000, 16);
    png.writeUInt32BE(9_000, 20);
    png.write("IDAT", 37, "ascii");
    return png.toString("base64");
  }
  const base64 = (mib: number, head = "") =>
    head + "A".repeat(Math.ceil((mib * MIB) / 3) * 4 - head.length);

  it.each([
    [
      "too many",
      "bots.tooManyPictures",
      () => Array.from({ length: 9 }, (_, index) => picture(`p${index}`)),
    ],
    // An animated picture is never recompressed, so one over 10 MiB cannot be sent.
    [
      "an animation that is too large",
      "bots.picturesTooLarge",
      () => [picture("gif", base64(11), "image/gif")],
    ],
    // A still too large to show the model is recompressed, unless decoding it is unsafe.
    [
      "a still with too many pixels",
      "bots.picturesTooLarge",
      () => [picture("huge", base64(6, hugePng()))],
    ],
    // Each fits on its own, but together they pass 40 MiB.
    [
      "too much together",
      "bots.picturesTooLarge",
      () => {
        const data = base64(9);
        return Array.from({ length: 5 }, (_, index) => picture(`g${index}`, data, "image/gif"));
      },
    ],
  ])("explains a broken limit instead of sending: %s", async (_case, message, attached) => {
    await openChat();
    const added = attached();
    drop(...added);
    fireEvent.click(screen.getByTestId("bot-message-send"));
    await screen.findByText(message);
    expect(screen.getAllByTestId("bot-picture")).toHaveLength(added.length);
    expect(sends()).toEqual([]);
  });

  it("recompresses a still too large to show the model and leaves other pictures alone", async () => {
    await openChat();
    // 3,932,160 bytes are 5 MiB in base64, the most the host passes to a model inline.
    const inline = 5 * MIB;
    const fits = "F".repeat(inline);
    const animation = base64(6);
    drop(
      picture("fits", fits),
      picture("still", base64(6)),
      picture("photo", base64(6), "image/jpeg"),
      picture("animation", animation, "image/gif"),
    );
    fireEvent.click(screen.getByTestId("bot-message-send"));
    await waitFor(() => expect(sends()).toHaveLength(1));
    const sent: string[] = sends()[0].images.map((image: { data: string }) => image.data);
    // Compared as booleans, so a failure does not print megabytes.
    expect(sent[0] === fits).toBe(true);
    expect(sent[3] === animation).toBe(true);
    for (const still of sent.slice(1, 3)) {
      expect(still.startsWith("R")).toBe(true);
      expect(still.length).toBeLessThanOrEqual(inline);
    }
  });

  it("sends one message when submitted again before the first is on its way", async () => {
    await openChat();
    drop(picture("a"));
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const encode = vi.spyOn(store, "encodeBase64").mockImplementation(async () => {
      await gate;
      return "aData";
    });
    const button = screen.getByTestId("bot-message-send");
    // Outside `act` and within one task, so the second press comes before the pending state renders.
    button.click();
    for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
    expect(encode).toHaveBeenCalledTimes(1);
    expect(button).toHaveProperty("disabled", false);
    button.click();
    await waitFor(() => expect(button).toHaveProperty("disabled", true));
    expect(pictures.dropDisabled).toBe(true);
    release();
    await waitFor(() => expect(screen.queryByTestId("bot-pictures")).toBeNull());
    expect(encode).toHaveBeenCalledTimes(1);
    expect(sends()).toHaveLength(1);
    // The next message goes out as usual.
    fireEvent.change(screen.getByTestId("bot-message-input"), { target: { value: "next" } });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    fireEvent.click(button);
    await waitFor(() => expect(sends()).toHaveLength(2));
  });

  it("forgets a failed message once one of its pictures is removed", async () => {
    await openChat(async () => {
      throw new Error("Response lost");
    });
    const send = async (count: number) => {
      fireEvent.click(screen.getByTestId("bot-message-send"));
      await waitFor(() => expect(sends()).toHaveLength(count));
      await screen.findByText("Response lost");
    };
    drop(picture("a"));
    await send(1);
    // A picture that was never in the failed message leaves it alone.
    drop(picture("b"));
    fireEvent.click(screen.getAllByTestId("bot-picture")[1]);
    await send(2);
    expect(sends()[1]).toEqual(sends()[0]);
    fireEvent.click(screen.getByTestId("bot-picture"));
    drop(picture("a"));
    await send(3);
    expect(sends()[2].messageId).not.toBe(sends()[0].messageId);
  });

  it("holds sending while a picked picture is being saved", async () => {
    await openChat();
    const button = screen.getByTestId("bot-message-send");
    fireEvent.change(screen.getByTestId("bot-message-input"), { target: { value: "hello" } });
    expect(button).toHaveProperty("disabled", false);
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(store, "save").mockImplementation(async () => {
      await gate;
      return picture("a");
    });
    pictures.pick.mockResolvedValue([
      { source: { kind: "blob", blob: new Blob(["a"]) }, mimeType: "image/png", fileName: "a" },
    ]);
    fireEvent.click(screen.getByTestId("attach-image"));
    await waitFor(() => expect(button).toHaveProperty("disabled", true));
    release();
    await screen.findByTestId("bot-picture");
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
  });

  it("keeps attached pictures out of garbage collection until they are removed", async () => {
    await openChat();
    const collect = vi.spyOn(store, "garbageCollect");
    drop(picture("a"));
    await garbageCollectAttachments({ referencedIds: new Set() });
    expect(collect).toHaveBeenLastCalledWith({ referencedIds: new Set(["a"]) });
    fireEvent.click(screen.getByTestId("bot-picture"));
    await garbageCollectAttachments({ referencedIds: new Set() });
    expect(collect).toHaveBeenLastCalledWith({ referencedIds: new Set() });
  });

  it("keeps the text with the pictures across a conversation switch", async () => {
    const other = {
      ...conversation,
      id: "99999999-9999-4999-8999-999999999999",
      channelId: "telegram",
      peer: "chat-7",
      sender: "alice",
    };
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.conversation.open.request") return { conversation };
      if (method === "bot.conversation.list.request")
        return { conversations: [conversation, other] };
      if (method === "bot.history.get.request") return { turns: [], nextSequence: null };
      if (method === "bot.message.send.request") return { turn: receipt };
      throw new Error(`Unexpected ${method}`);
    });
    renderChat({});
    await waitFor(() =>
      expect(screen.getByTestId("bot-message-input")).toHaveProperty("disabled", false),
    );
    drop(picture("a"));
    fireEvent.change(screen.getByTestId("bot-message-input"), {
      target: { value: "what is this?" },
    });
    const pick = async (id: string) =>
      fireEvent.change(await screen.findByTestId("bot-conversation-options"), {
        target: { value: id },
      });
    await pick(other.id);
    await waitFor(() => expect(screen.queryByTestId("bot-message-input")).toBeNull());
    await pick("");
    await screen.findByTestId("bot-message-input");
    fireEvent.click(screen.getByTestId("bot-message-send"));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]).toMatchObject({ text: "what is this?", images: [{ data: "aData" }] });
  });

  it("refuses dropped files that are not pictures", async () => {
    await openChat();
    const sink = pictures.sink as FileDropSink;
    sink.onGenericFiles?.([
      { kind: "web-file", file: new File(["a"], "a.png", { type: "image/png" }) },
    ]);
    expect(pictures.toastError).not.toHaveBeenCalled();
    sink.onGenericFiles?.([
      { kind: "web-file", file: new File(["a"], "a.pdf", { type: "application/pdf" }) },
    ]);
    expect(pictures.toastError).toHaveBeenCalledWith("bots.picturesOnly");
  });

  it("offers no way to attach on a host without the feature", async () => {
    pictures.supported = false;
    await openChat();
    expect(screen.queryByTestId("attach-image")).toBeNull();
    expect(screen.queryByTestId("bot-accepts-paste")).toBeNull();
    expect(screen.getByTestId("bot-drop-zone").getAttribute("data-disabled")).toBe("true");
    fireEvent.change(screen.getByTestId("bot-message-input"), { target: { value: "hello" } });
    fireEvent.click(screen.getByTestId("bot-message-send"));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]).not.toHaveProperty("images");
  });

  it("shows a turn's pictures with its text, but only files of the host", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.conversation.open.request") return { conversation };
      if (method === "bot.history.get.request")
        return {
          turns: [
            {
              ...receipt,
              images: [
                "https://example.test/a.png",
                "data:image/png;base64,AA==",
                "/data/a.png",
                "C:\\data\\b.png",
              ].map((path) => ({ path, mimeType: "image/png" })),
            },
          ],
          nextSequence: null,
        };
      throw new Error(`Unexpected ${method}`);
    });
    renderChat({});
    const message = await screen.findByTestId("user-message");
    expect(message.textContent).toBe("hello");
    expect(message.getAttribute("data-images")).toBe("/data/a.png,C:\\data\\b.png");
  });
});

describe("Bot conversation presentation", () => {
  const withHistory = (turns: BotTurn[]) =>
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.conversation.open.request") return { conversation };
      if (method === "bot.history.get.request") return { turns, nextSequence: null };
      if (method === "bot.turn.get.request") return { turn: turns[0] };
      if (method === "bot.turn.cancel.request") return {};
      throw new Error(`Unexpected ${method}`);
    });

  it("shows the prompt and the reply as separate messages", async () => {
    withHistory([receipt]);
    renderChat({});
    expect((await screen.findByTestId("user-message")).textContent).toBe("hello");
    const reply = await screen.findByTestId("assistant-message");
    expect(reply.textContent).toBe("reply");
    expect(screen.getByTestId("user-message").contains(reply)).toBe(false);
  });

  it("keeps distinct assistant messages as separate bubbles", async () => {
    withHistory([
      {
        ...receipt,
        messages: [
          { id: "first", text: "first reply", status: "completed" },
          { id: "second", text: "second reply", status: "completed" },
        ],
        reply: "second reply",
      },
    ]);
    renderChat({});
    const replies = await screen.findAllByTestId("assistant-message");
    expect(replies.map((reply) => reply.textContent)).toEqual(["first reply", "second reply"]);
  });

  it("lists the hidden session as a subagent and opens it as an agent tab", async () => {
    withHistory([{ ...receipt, status: "running" }]);
    renderChat({});
    const row = await screen.findByTestId(`subagent-${sessionAgentId}`);
    expect(row.textContent).toBe("bots.session");
    expect(row.getAttribute("data-status")).toBe("running");
    fireEvent.click(row);
    expect(openPreferredWorkspaceTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { kind: "agent", agentId: sessionAgentId },
        source: "subagents",
      }),
    );
  });

  it("omits the session row until the first turn creates the session", async () => {
    withHistory([]);
    renderChat({});
    await waitFor(() =>
      expect(screen.getByTestId("bot-message-input")).toHaveProperty("disabled", false),
    );
    expect(screen.queryByTestId(`subagent-${sessionAgentId}`)).toBeNull();
  });

  it("omits the session row after a reset until a new turn starts", async () => {
    withHistory([{ ...receipt, generation: 0 }]);
    renderChat({});
    await screen.findByTestId("assistant-message");
    expect(screen.queryByTestId(`subagent-${sessionAgentId}`)).toBeNull();
  });

  it("closes the retired session tab when a reset rotates the session", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.conversation.open.request") return { conversation };
      if (method === "bot.history.get.request") return { turns: [receipt], nextSequence: null };
      if (method === "bot.conversation.reset.request")
        return { conversation: { ...conversation, generation: 2, sessionAgentId: "next" } };
      throw new Error(`Unexpected ${method}`);
    });
    renderChat({});
    await screen.findByTestId(`subagent-${sessionAgentId}`);
    fireEvent.click(screen.getByTestId("bot-reset"));
    await waitFor(() =>
      expect(closeBotSessionTab).toHaveBeenCalledWith("host", "workspace", sessionAgentId),
    );
    expect(screen.queryByTestId(`subagent-${sessionAgentId}`)).toBeNull();
  });

  it("shows the Bot's model like the session composer and opens settings instead of changing it", async () => {
    withHistory([receipt]);
    const onOpenSettings = vi.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <BotChat
          serverId="host"
          workspaceId="workspace"
          cwd="/w"
          bot={{ ...bot, execution: { ...bot.execution, model: "gpt-b" } }}
          interactive
          onOpenSettings={onOpenSettings}
        />
      </QueryClientProvider>,
    );
    const pill = await screen.findByTestId("bot-execution");
    expect(pill.textContent).toBe("B");
    fireEvent.click(pill);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(botRequest.mock.calls.map(([method]) => method)).not.toContain("bot.update.request");
  });

  it("names the provider default when the Bot chose no model", async () => {
    withHistory([receipt]);
    renderChat({});
    expect((await screen.findByTestId("bot-execution")).textContent).toBe("A");
  });

  it("resets the Bot-wide context using the new capability", async () => {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.conversation.open.request") return { conversation };
      if (method === "bot.chat.list.request") return { chats: [] };
      if (method === "bot.history.get.request") return { turns: [receipt], nextSequence: null };
      if (method === "bot.context.reset.request")
        return { conversation: { ...conversation, generation: 2, sessionAgentId: "next" } };
      throw new Error(`Unexpected ${method}`);
    });
    sharedContext.current = true;
    const externalHistory = botKeys.history("host", "workspace", "external");
    queryClient.setQueryData(externalHistory, [{ ...receipt, status: "queued" }]);
    renderChat({});
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    await screen.findByTestId(`subagent-${sessionAgentId}`);
    fireEvent.click(screen.getByTestId("bot-reset"));
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith("bot.context.reset.request", {
        workspaceId: "workspace",
      }),
    );
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: botKeys.conversations("host", "workspace", bot.builtinChannelId),
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["bot-history", "host", "workspace"] });
    expect(queryClient.getQueryState(externalHistory)?.isInvalidated).toBe(true);
    expect(screen.queryByTestId("bot-chat-policies")).toBeNull();
  });

  it("hides a passive group input's silent response", async () => {
    withHistory([
      {
        ...receipt,
        passive: true,
        silent: true,
        reply: "NO_REPLY",
        messages: [{ id: "silent", text: "NO_REPLY", status: "completed" }],
      },
    ]);
    renderChat({});
    await screen.findByTestId(`bot-silent-${receipt.id}`);
    expect(screen.queryByText("NO_REPLY")).toBeNull();
    expect(screen.getByText("bots.noReplyNeeded")).toBeTruthy();
  });

  it("cancels the running turn from the composer", async () => {
    withHistory([{ ...receipt, status: "running" }]);
    renderChat({});
    fireEvent.click(await screen.findByTestId("bot-cancel"));
    await waitFor(() =>
      expect(botRequest).toHaveBeenCalledWith("bot.turn.cancel.request", {
        workspaceId: "workspace",
        turnId: receipt.id,
      }),
    );
  });
});

describe("Bot wake turns", () => {
  const notification = {
    id: "agent:a1:2026-11-12T00:00:00Z",
    workspaceId: "workspace",
    scope: "workspace",
    kind: "agent_finished",
    agentId: "a1",
    scheduleId: null,
    runId: null,
    terminalId: null,
    title: 'Agent "fix tests" finished',
    summary: "All green",
    at: "2026-11-12T00:00:00Z",
    conversationId: conversation.id,
  };
  const wakeTurn: BotTurn = {
    ...receipt,
    id: "55555555-5555-4555-8555-555555555555",
    messageId: "notification:55555555-5555-4555-8555-555555555555",
    sequence: 2,
    text: "<ait-notifications>machine text</ait-notifications>",
    reply: "Tests pass now.",
    messages: [{ id: "m1", text: "Tests pass now.", status: "completed" }],
    wake: {
      notifications: [
        notification,
        {
          ...notification,
          id: "schedule:s1:r1",
          kind: "schedule_failed",
          agentId: "a2",
          scheduleId: "s1",
          runId: "r1",
          title: 'Schedule "nightly" run failed',
          summary: null,
        },
        {
          ...notification,
          id: "agent:elsewhere:1",
          workspaceId: "other-workspace",
          agentId: "elsewhere",
          title: 'Agent "elsewhere" finished',
          summary: null,
        },
      ],
    },
  };
  function serve(turns: BotTurn[]) {
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.conversation.open.request") return { conversation };
      if (method === "bot.history.get.request") return { turns, nextSequence: null };
      if (method === "bot.turn.get.request") return { turn: turns.find(isPendingTurn) };
      throw new Error(`Unexpected ${method}`);
    });
  }
  function isPendingTurn(turn: BotTurn) {
    return turn.status === "running";
  }

  it("shows what woke the Bot instead of a user message and links subjects in this workspace", async () => {
    serve([receipt, wakeTurn]);
    renderChat({});
    await screen.findByTestId(`bot-wake-${wakeTurn.id}`);
    expect(screen.queryByText(wakeTurn.text)).toBeNull();
    // Only the legacy user turn renders a user bubble.
    expect(screen.getAllByTestId("user-message").map((node) => node.textContent)).toEqual([
      "hello",
    ]);
    expect(screen.getByText("All green")).toBeTruthy();
    expect(screen.getByText("Tests pass now.")).toBeTruthy();
    fireEvent.click(screen.getByTestId(`bot-wake-open-${notification.id}`));
    fireEvent.click(screen.getByTestId("bot-wake-open-schedule:s1:r1"));
    expect(openPreferredWorkspaceTarget.mock.calls.map(([input]) => input.target)).toEqual([
      { kind: "agent", agentId: "a1" },
      { kind: "schedule", scheduleId: "s1" },
    ]);
    expect(openPreferredWorkspaceTarget.mock.calls[0][0]).not.toHaveProperty("pin");
    // A subject in another workspace of the Bot's scope stays plain text.
    expect(screen.getByText('Agent "elsewhere" finished')).toBeTruthy();
    expect(screen.queryByTestId("bot-wake-open-agent:elsewhere:1")).toBeNull();
  });

  describe("tasks", () => {
    const ticketId = "66666666-6666-4666-8666-666666666666";
    const reported: BotTurn = {
      ...wakeTurn,
      wake: {
        notifications: [
          {
            ...notification,
            id: `report:${ticketId}:3`,
            kind: "ticket_blocked",
            title: "Fix login",
            summary: "Which provider should log in?",
            ticketId,
            ticketTitle: "Fix login",
          },
          {
            ...notification,
            id: `report:${ticketId}:4`,
            kind: "ticket_done",
            title: "Fix login",
            summary: null,
            ticketId,
            ticketTitle: "Fix login",
          },
          {
            ...notification,
            id: `report:${ticketId}:5`,
            kind: "ticket_failed",
            title: "Fix login",
            summary: null,
          },
        ],
      },
    };
    function serveWithTickets(turns: BotTurn[]) {
      botRequest.mockImplementation(async (method: string) => {
        if (method === "bot.conversation.open.request") return { conversation };
        if (method === "bot.conversation.list.request") return { conversations: [conversation] };
        if (method === "bot.history.get.request") return { turns, nextSequence: null };
        if (method === "bot.ticket.list.request") return { tickets: [] };
        throw new Error(`Unexpected ${method}`);
      });
    }

    it("shows no tasks and sends no ticket request on hosts without tickets", async () => {
      serveWithTickets([reported]);
      renderChat({});
      await screen.findByTestId(`bot-wake-${reported.id}`);
      expect(screen.queryByTestId("bot-tickets")).toBeNull();
      // The task a report names stays plain text with nothing to open.
      const named = screen.getByTestId(`bot-wake-ticket-report:${ticketId}:3`);
      expect(named.textContent).toBe("bots.tickets.linked");
      fireEvent.click(named);
      expect(screen.queryByTestId("bot-ticket-sheet")).toBeNull();
      expect(botRequest.mock.calls.some(([method]) => method.startsWith("bot.ticket."))).toBe(
        false,
      );
    });

    it("labels worker reports and opens the task a wake card names", async () => {
      tickets.current = true;
      serveWithTickets([reported]);
      renderChat({});
      await screen.findByTestId(`bot-wake-${reported.id}`);
      await screen.findByTestId("bot-tickets");
      await waitFor(() =>
        expect(botRequest).toHaveBeenCalledWith("bot.ticket.list.request", {
          workspaceId: "workspace",
          limit: 50,
        }),
      );
      for (const kind of ["ticket_blocked", "ticket_done", "ticket_failed"]) {
        expect(screen.getByLabelText(`bots.notifications.kind.${kind}`)).toBeTruthy();
      }
      expect(screen.queryByTestId(`bot-wake-ticket-report:${ticketId}:5`)).toBeNull();
      fireEvent.click(screen.getByTestId(`bot-wake-ticket-report:${ticketId}:3`));
      const sheet = await screen.findByTestId("bot-ticket-sheet");
      expect(sheet.getAttribute("data-ticket")).toBe(ticketId);
      expect(sheet.getAttribute("data-read-only")).toBe("false");
      // Closing keeps the sheet mounted until its dismissal finishes.
      fireEvent.click(screen.getByTestId("bot-ticket-sheet-close"));
      expect(screen.getByTestId("bot-ticket-sheet").getAttribute("data-visible")).toBe("false");
      fireEvent.click(screen.getByTestId("bot-ticket-sheet-dismiss"));
      expect(screen.queryByTestId("bot-ticket-sheet")).toBeNull();
    });

    it("opens tasks read-only for guests", async () => {
      tickets.current = true;
      serveWithTickets([reported]);
      renderChat({ serverId: "shared:grant" });
      fireEvent.click(await screen.findByTestId(`bot-wake-ticket-report:${ticketId}:4`));
      const sheet = await screen.findByTestId("bot-ticket-sheet");
      expect(sheet.getAttribute("data-read-only")).toBe("true");
    });

    it("hides tasks for a retired Bot", async () => {
      tickets.current = true;
      serveWithTickets([reported]);
      renderChat({ bot: { ...bot, state: { kind: "retired", at: "2026-11-13" } } });
      await screen.findByTestId(`bot-wake-${reported.id}`);
      expect(screen.queryByTestId("bot-tickets")).toBeNull();
      expect(botRequest.mock.calls.some(([method]) => method.startsWith("bot.ticket."))).toBe(
        false,
      );
    });
  });

  it("collapses a silent wake turn to one note without the sentinel", async () => {
    serve([
      {
        ...wakeTurn,
        reply: "NO_REPLY",
        messages: [{ id: "m1", text: " NO_REPLY\n", status: "completed" }],
        silent: true,
      },
    ]);
    renderChat({});
    await screen.findByTestId(`bot-silent-${wakeTurn.id}`);
    expect(screen.getByText("bots.notifications.silent")).toBeTruthy();
    expect(screen.queryByText(/NO_REPLY/)).toBeNull();
    expect(screen.queryAllByTestId("assistant-message")).toHaveLength(0);
  });

  it("never flashes the sentinel while a wake turn streams", async () => {
    const running = (text: string): BotTurn => ({
      ...wakeTurn,
      status: "running",
      delivery: "pending",
      reply: null,
      messages: [{ id: "m1", text, status: "streaming" }],
    });
    serve([running("NO_REP")]);
    renderChat({});
    await screen.findByTestId(`bot-turn-status-${wakeTurn.id}`);
    expect(screen.queryAllByTestId("assistant-message")).toHaveLength(0);
    cleanup();
    queryClient.clear();
    serve([running("Now")]);
    renderChat({});
    expect(await screen.findByText("Now")).toBeTruthy();
  });

  it("keeps a user turn that replies with the sentinel text unchanged", async () => {
    serve([
      {
        ...receipt,
        reply: "NO_REPLY",
        messages: [{ id: "m1", text: "NO_REPLY", status: "completed" }],
      },
    ]);
    renderChat({});
    expect(await screen.findByText("NO_REPLY")).toBeTruthy();
    expect(screen.getByTestId("user-message").textContent).toBe("hello");
    expect(screen.queryByTestId(`bot-silent-${receipt.id}`)).toBeNull();
  });
});

describe("Bot conversations in other channels", () => {
  const telegram = {
    ...conversation,
    id: "66666666-6666-4666-8666-666666666666",
    channelId: "77777777-7777-4777-8777-777777777777",
    channelKind: "telegram",
    peer: "chat-7",
    sender: "alice",
    thread: null,
    sessionAgentId: "99999999-9999-4999-8999-999999999999",
    lastActivityAt: "2026-11-14T00:00:00Z",
  };
  const answered: BotTurn = {
    ...receipt,
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    conversationId: telegram.id,
    text: "Is the fix deployed?",
    reply: "Deployed.",
    messages: [{ id: "m1", text: "Deployed.", status: "completed" }],
  };
  const woke: BotTurn = {
    ...answered,
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    messageId: "notification:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    sequence: 2,
    text: '<ait-input kind="bot_wake">machine text</ait-input>',
    reply: "NO_REPLY",
    messages: [{ id: "m2", text: "NO_REPLY", status: "completed" }],
    silent: true,
    wake: {
      notifications: [
        {
          id: "agent:a1:1",
          workspaceId: "workspace",
          kind: "agent_finished",
          agentId: "a1",
          title: 'Agent "deploy" finished',
          summary: null,
          at: "2026-11-14T00:00:00Z",
          conversationId: telegram.id,
        },
      ],
    },
  };

  function serve(conversations: (typeof conversation)[]) {
    botRequest.mockImplementation(async (method: string, params: { conversationId?: string }) => {
      if (method === "bot.conversation.open.request") return { conversation };
      if (method === "bot.conversation.list.request") return { conversations };
      if (method === "bot.history.get.request")
        return {
          turns: params.conversationId === telegram.id ? [answered, woke] : [receipt],
          nextSequence: null,
        };
      throw new Error(`Unexpected ${method}`);
    });
  }

  it("shows another channel's conversation read-only, rendered like the built-in one", async () => {
    serve([conversation, telegram]);
    renderChat({});
    await screen.findByTestId("bot-conversation");
    const switcher = screen.getByTestId("bot-conversation-options") as HTMLSelectElement;
    expect([...switcher.options].map((option) => option.textContent)).toEqual([
      "bots.conversationOwner",
      "bots.telegram · chat-7 · alice",
    ]);
    await screen.findByText("reply");
    expect(screen.getByTestId("bot-message-input")).toBeTruthy();

    fireEvent.change(switcher, { target: { value: telegram.id } });

    expect(await screen.findByText("Deployed.")).toBeTruthy();
    expect(screen.getByText("Is the fix deployed?")).toBeTruthy();
    expect(screen.getByTestId(`bot-wake-${woke.id}`)).toBeTruthy();
    expect(screen.getByTestId(`bot-silent-${woke.id}`)).toBeTruthy();
    expect(screen.queryByText("reply")).toBeNull();
    expect(screen.queryByText("bots.conversationReadOnly")).toBeNull();
    expect(screen.queryByTestId("bot-message-input")).toBeNull();
    expect(screen.queryByTestId("bot-reset")).toBeNull();
    expect(screen.queryByTestId(`subagent-${telegram.sessionAgentId}`)).toBeNull();
    expect(
      botRequest.mock.calls.some(
        ([method, params]) =>
          method === "bot.history.get.request" && params.conversationId === telegram.id,
      ),
    ).toBe(true);
    expect(botRequest.mock.calls.map(([method]) => method)).not.toContain(
      "bot.message.send.request",
    );

    // Switching back to the built-in conversation restores the composer.
    fireEvent.change(screen.getByTestId("bot-conversation-options"), { target: { value: "" } });
    expect(await screen.findByText("reply")).toBeTruthy();
    expect(screen.getByTestId("bot-message-input")).toBeTruthy();
  });

  it("offers no switch while the Bot has only its built-in conversation", async () => {
    serve([conversation]);
    renderChat({});
    await screen.findByText("reply");
    await waitFor(() =>
      expect(botRequest.mock.calls.map(([method]) => method)).toContain(
        "bot.conversation.list.request",
      ),
    );
    expect(screen.queryByTestId("bot-conversation")).toBeNull();
  });

  it("lets a guest read other conversations too, without writing", async () => {
    serve([conversation, telegram]);
    render(
      <QueryClientProvider client={queryClient}>
        <BotChat serverId="shared:grant" workspaceId="workspace" cwd="/w" bot={bot} interactive />
      </QueryClientProvider>,
    );
    await screen.findByTestId("bot-conversation");
    const switcher = screen.getByTestId("bot-conversation-options") as HTMLSelectElement;
    fireEvent.change(switcher, { target: { value: telegram.id } });
    expect(await screen.findByText("Deployed.")).toBeTruthy();
    expect(screen.queryByTestId("bot-message-input")).toBeNull();
    expect(botRequest.mock.calls.map(([method]) => method)).not.toContain(
      "bot.conversation.open.request",
    );
  });
});

describe("Bot chat scroll restoration", () => {
  const telegram = {
    ...conversation,
    id: "66666666-6666-4666-8666-666666666666",
    channelId: "77777777-7777-4777-8777-777777777777",
    channelKind: "telegram",
    peer: "chat-7",
    sender: "alice",
    thread: null,
    sessionAgentId: "99999999-9999-4999-8999-999999999999",
    lastActivityAt: "2026-11-14T00:00:00Z",
  };
  const answered: BotTurn = {
    ...receipt,
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    conversationId: telegram.id,
    text: "Is the fix deployed?",
    reply: "Deployed.",
    messages: [{ id: "m1", text: "Deployed.", status: "completed" }],
  };

  function serve(
    turns: (params: { conversationId?: string }) => BotTurn[],
    conversations: (typeof conversation)[] = [conversation],
  ) {
    botRequest.mockImplementation(async (method: string, params?: { conversationId?: string }) => {
      if (method === "bot.conversation.open.request") return { conversation };
      if (method === "bot.conversation.list.request") return { conversations };
      if (method === "bot.history.get.request")
        return { turns: turns(params ?? {}), nextSequence: null };
      throw new Error(`Unexpected ${method}`);
    });
  }

  it("keeps the newest turn in view across a tab switch and ignores hidden-list scroll noise", async () => {
    serve(() => [receipt]);
    const { rerender } = renderChat();
    await screen.findByText("reply");
    measureContent();
    scrollList(800); // 1200 - 400 - 800 = 0: the newest turn is in view.
    await settleFrames();
    scrollHarness.scrollToEnd.mockClear();
    scrollHarness.scrollToOffset.mockClear();

    rerender(chatTree({ active: false }));
    // Hiding a retained panel resets the list and reports zero-size measurements.
    scrollList(0);
    scrollList(0, { content: 0, viewport: 0 });
    measureContent(0);

    rerender(chatTree({ active: true }));
    expect(scrollHarness.scrollToEnd).toHaveBeenCalledWith({ animated: false });
    expect(scrollHarness.scrollToOffset).not.toHaveBeenCalled();

    // The restore also settles on the next frame, and a zero-size measurement after it
    // still cannot overwrite the bottom the reader left.
    await settleFrames();
    scrollList(0, { content: 0, viewport: 0 });
    rerender(chatTree({ active: false }));
    rerender(chatTree({ active: true }));
    await settleFrames();
    expect(scrollHarness.scrollToEnd).toHaveBeenLastCalledWith({ animated: false });
    expect(scrollHarness.scrollToOffset).not.toHaveBeenCalled();
  });

  it("restores a history position across a tab switch without snapping back to the bottom", async () => {
    serve(() => [receipt]);
    const { rerender } = renderChat();
    await screen.findByText("reply");
    measureContent();
    scrollList(320); // 1200 - 400 - 320 = 480: reading history.
    await settleFrames();
    scrollHarness.scrollToEnd.mockClear();
    scrollHarness.scrollToOffset.mockClear();

    rerender(chatTree({ active: false }));
    scrollList(0);
    scrollList(0, { content: 0, viewport: 0 });

    rerender(chatTree({ active: true }));
    expect(scrollHarness.scrollToOffset).toHaveBeenCalledWith({ offset: 320, animated: false });
    await settleFrames();
    expect(scrollHarness.scrollToOffset).toHaveBeenLastCalledWith({
      offset: 320,
      animated: false,
    });
    expect(scrollHarness.scrollToEnd).not.toHaveBeenCalled();
  });

  it("restores a history position when the tab set remounts the panel", async () => {
    serve(() => [receipt]);
    const first = renderChat();
    await screen.findByText("reply");
    measureContent();
    scrollList(320);
    await settleFrames();
    first.unmount();
    scrollHarness.scrollToEnd.mockClear();
    scrollHarness.scrollToOffset.mockClear();

    // Beyond the tab set's mount cap the panel starts cold, reading its history again.
    queryClient.removeQueries({ queryKey: botKeys.histories("host", "workspace") });
    renderChat();
    measureContent();
    await screen.findByText("reply");
    measureContent();
    await settleFrames();
    expect(scrollHarness.scrollToOffset).toHaveBeenLastCalledWith({
      offset: 320,
      animated: false,
    });
    expect(scrollHarness.scrollToEnd).not.toHaveBeenCalled();
  });

  it("keeps a separate scroll position for each conversation", async () => {
    serve(
      (params) => (params.conversationId === telegram.id ? [answered] : [receipt]),
      [conversation, telegram],
    );
    renderChat();
    await screen.findByText("reply");
    measureContent();
    scrollList(320);
    await settleFrames();
    scrollHarness.scrollToEnd.mockClear();
    scrollHarness.scrollToOffset.mockClear();

    // The other conversation was never scrolled, so it opens on its newest turn.
    fireEvent.change(screen.getByTestId("bot-conversation-options"), {
      target: { value: telegram.id },
    });
    await screen.findByText("Deployed.");
    measureContent();
    await settleFrames();
    expect(scrollHarness.scrollToEnd).toHaveBeenCalledWith({ animated: false });
    scrollList(560, { content: 1600 }); // 1600 - 400 - 560 = 640: reading its history.
    await settleFrames();
    scrollHarness.scrollToEnd.mockClear();
    scrollHarness.scrollToOffset.mockClear();

    fireEvent.change(screen.getByTestId("bot-conversation-options"), { target: { value: "" } });
    await screen.findByText("reply");
    measureContent();
    await settleFrames();
    expect(scrollHarness.scrollToOffset).toHaveBeenLastCalledWith({
      offset: 320,
      animated: false,
    });
    expect(scrollHarness.scrollToEnd).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId("bot-conversation-options"), {
      target: { value: telegram.id },
    });
    await screen.findByText("Deployed.");
    measureContent(1600);
    await settleFrames();
    expect(scrollHarness.scrollToOffset).toHaveBeenLastCalledWith({
      offset: 560,
      animated: false,
    });
  });

  it("follows the newest turn again after sending from history", async () => {
    const sent: BotTurn = {
      ...receipt,
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      sequence: 2,
      text: "a new question",
      reply: "a fresh reply",
      messages: [{ id: "m3", text: "a fresh reply", status: "completed" }],
    };
    let turns = [receipt];
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.conversation.open.request") return { conversation };
      if (method === "bot.history.get.request") return { turns, nextSequence: null };
      if (method === "bot.message.send.request") {
        turns = [...turns, sent];
        return { turn: sent, accepted: true, duplicate: false };
      }
      throw new Error(`Unexpected ${method}`);
    });
    renderChat();
    await screen.findByText("reply");
    measureContent();
    scrollList(320);
    await settleFrames();
    scrollHarness.scrollToEnd.mockClear();
    scrollHarness.scrollToOffset.mockClear();

    const input = screen.getByTestId("bot-message-input") as HTMLTextAreaElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: "a new question" } });
    fireEvent.click(screen.getByTestId("bot-message-send"));
    expect(await screen.findByText("a fresh reply")).toBeTruthy();
    // The turn the reader asked for grows the list, so it follows the bottom again.
    measureContent(1500);
    await settleFrames();
    expect(scrollHarness.scrollToEnd).toHaveBeenLastCalledWith({ animated: false });
  });

  it("prefers the underlying ScrollView scrollToEnd over VirtualizedList's cached-frame estimate", async () => {
    scrollHarness.useResponder = true;
    serve(() => [receipt]);
    const { rerender } = renderChat();
    await screen.findByText("reply");
    measureContent();
    scrollList(800);
    await settleFrames();
    scrollHarness.scrollToEnd.mockClear();
    scrollHarness.responderScrollToEnd.mockClear();

    rerender(chatTree({ active: false }));
    rerender(chatTree({ active: true }));
    await settleFrames();
    expect(scrollHarness.responderScrollToEnd).toHaveBeenCalledWith({ animated: false });
    expect(scrollHarness.scrollToEnd).not.toHaveBeenCalled();
  });

  it("stays pinned to the bottom when batch rendering grows contentSize before scroll catches up", async () => {
    serve(() => [receipt]);
    const { rerender } = renderChat();
    await screen.findByText("reply");
    measureContent();
    scrollList(800, { content: 1200, viewport: 400 });
    await settleFrames();
    // Content grows to 3000 while a scroll event still reports the previous offset 800.
    scrollList(800, { content: 3000, viewport: 400 });
    scrollHarness.scrollToEnd.mockClear();
    scrollHarness.scrollToOffset.mockClear();

    rerender(chatTree({ active: false }));
    rerender(chatTree({ active: true }));
    await settleFrames();
    expect(scrollHarness.scrollToEnd).toHaveBeenCalledWith({ animated: false });
    expect(scrollHarness.scrollToOffset).not.toHaveBeenCalled();
  });

  it("keeps the saved history position pending when history arrives after 30 frames", async () => {
    let resolveHistory: ((value: { turns: BotTurn[]; nextSequence: null }) => void) | null = null;
    let delayHistory = false;
    botRequest.mockImplementation(async (method: string) => {
      if (method === "bot.conversation.open.request") return { conversation };
      if (method === "bot.conversation.list.request") return { conversations: [conversation] };
      if (method === "bot.history.get.request") {
        if (delayHistory) {
          return new Promise<{ turns: BotTurn[]; nextSequence: null }>((resolve) => {
            resolveHistory = resolve;
          });
        }
        return { turns: [receipt], nextSequence: null };
      }
      throw new Error(`Unexpected ${method}`);
    });

    const first = renderChat();
    await screen.findByText("reply");
    measureContent();
    scrollList(320);
    await settleFrames();
    first.unmount();
    scrollHarness.scrollToEnd.mockClear();
    scrollHarness.scrollToOffset.mockClear();

    // Remount with an empty history cache and a slow history response that resolves after 35 frames.
    queryClient.removeQueries({ queryKey: botKeys.histories("host", "workspace") });
    delayHistory = true;
    renderChat();
    await waitFor(() => expect(resolveHistory).not.toBeNull());
    for (let frame = 0; frame < 35; frame += 1) {
      await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    }
    // Frame retries stop after 30 frames, but the restore stays pending until history arrives.
    scrollHarness.scrollToOffset.mockClear();
    scrollHarness.scrollToEnd.mockClear();

    await act(async () => {
      resolveHistory?.({ turns: [receipt], nextSequence: null });
    });
    await screen.findByText("reply");
    measureContent();
    await settleFrames();
    expect(scrollHarness.scrollToOffset).toHaveBeenLastCalledWith({
      offset: 320,
      animated: false,
    });
    expect(scrollHarness.scrollToEnd).not.toHaveBeenCalled();
  });

  it("applies a delayed send receipt only to the conversation that sent it", async () => {
    const sent: BotTurn = {
      ...receipt,
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      conversationId: conversation.id,
      sequence: 2,
      text: "delayed question",
      reply: "delayed reply",
      messages: [{ id: "m4", text: "delayed reply", status: "completed" }],
    };
    let resolveSend: ((value: { turn: BotTurn; accepted: true; duplicate: false }) => void) | null =
      null;
    let builtinTurns = [receipt];
    botRequest.mockImplementation(async (method: string, params?: { conversationId?: string }) => {
      if (method === "bot.conversation.open.request") return { conversation };
      if (method === "bot.conversation.list.request")
        return { conversations: [conversation, telegram] };
      if (method === "bot.history.get.request")
        return {
          turns: params?.conversationId === telegram.id ? [answered] : builtinTurns,
          nextSequence: null,
        };
      if (method === "bot.message.send.request") {
        return new Promise((resolve) => {
          resolveSend = resolve;
        });
      }
      throw new Error(`Unexpected ${method}`);
    });

    const { rerender } = renderChat();
    await screen.findByText("reply");
    measureContent();
    scrollList(320);
    await settleFrames();

    const input = screen.getByTestId("bot-message-input") as HTMLTextAreaElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: "delayed question" } });
    fireEvent.click(screen.getByTestId("bot-message-send"));
    await waitFor(() => expect(resolveSend).not.toBeNull());

    // Switch to Telegram and scroll into its history before the send receipt arrives.
    fireEvent.change(screen.getByTestId("bot-conversation-options"), {
      target: { value: telegram.id },
    });
    await screen.findByText("Deployed.");
    measureContent(1600);
    await settleFrames();
    scrollList(560, { content: 1600 });
    await settleFrames();

    await act(async () => {
      builtinTurns = [...builtinTurns, sent];
      resolveSend?.({ turn: sent, accepted: true, duplicate: false });
    });
    await settleFrames();
    scrollHarness.scrollToEnd.mockClear();
    scrollHarness.scrollToOffset.mockClear();

    // Switching away and back must keep Telegram at 560 px.
    rerender(chatTree({ active: false }));
    rerender(chatTree({ active: true }));
    await settleFrames();
    expect(scrollHarness.scrollToOffset).toHaveBeenLastCalledWith({
      offset: 560,
      animated: false,
    });
    expect(scrollHarness.scrollToEnd).not.toHaveBeenCalled();

    // Switching back to the built-in conversation follows the newly sent turn to the bottom.
    scrollHarness.scrollToEnd.mockClear();
    scrollHarness.scrollToOffset.mockClear();
    fireEvent.change(screen.getByTestId("bot-conversation-options"), { target: { value: "" } });
    await screen.findByText("delayed reply");
    measureContent(1500);
    await settleFrames();
    expect(scrollHarness.scrollToEnd).toHaveBeenLastCalledWith({ animated: false });
    expect(scrollHarness.scrollToOffset).not.toHaveBeenCalled();
  });
});
