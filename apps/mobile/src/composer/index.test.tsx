/** @vitest-environment jsdom */
import React, { type ComponentProps, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ForgeSearchItem } from "@ait/protocol/messages";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { AttachmentMetadata, UserComposerAttachment } from "@/attachments/types";
import {
  resetWorkspaceAttachmentsStore,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import { ChatQuoteProvider, useChatQuoteTarget, type ChatQuoteTarget } from "@/chat-quote/target";
import { agentCommandRevisionKey } from "@/data/agent-commands-query";
import { markDeliveredSendError } from "@/stores/message-submission-model";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { createUserMessage } from "@/types/stream";
import { ComposerEditingSession } from "./editing-session";
import type { MessageInputProps, MessageInputRef } from "./input/input";
import type { TextReplacement } from "./types";
import { Composer } from "./index";

const SERVER = "server-1";
const AGENT = "agent-1";

const h = vi.hoisted(() => ({
  inputProps: null as unknown,
  editor: {
    mounted: true,
    text: "",
    selection: { start: 0, end: 0 },
    focus: null as unknown as () => void,
    blur: null as unknown as () => void,
    runKeyboardAction: null as unknown as (action: string) => boolean,
    element: null as HTMLElement | null,
  },
  client: null as unknown,
  runtimeClient: undefined as unknown,
  isConnected: true,
  compact: false,
  native: false,
  toastError: null as unknown as (message: string) => void,
  voice: null as unknown,
  sendBehavior: "interrupt" as "interrupt" | "steer" | "queue",
  shortcuts: {} as Record<string, string[][] | null>,
  keyboard: null as unknown,
  autocompleteInput: null as unknown,
  autocompleteResult: null as unknown,
  fileDrop: null as unknown,
  fileDropOptions: null as unknown,
  pickImages: null as unknown as () => Promise<unknown>,
  takePhoto: null as unknown as () => Promise<unknown>,
  pickFiles: null as unknown as () => Promise<unknown>,
  remoteUrl: null as string | null,
  forge: "github",
  prStatusInput: null as unknown,
  forgeSearchInput: null as unknown,
  forgeSearchResult: { data: undefined as unknown, isFetching: false },
  forgeBindingInput: null as unknown,
  forgeResolving: false,
  markForgeAttachmentRemoved: null as unknown as (attachment: unknown) => void,
  persistFromBlob: null as unknown as (input: unknown) => Promise<unknown>,
  persistFromDataUrl: null as unknown as (input: unknown) => Promise<unknown>,
  persistFromFileUri: null as unknown as (input: unknown) => Promise<unknown>,
  deleteAttachments: null as unknown as (input: unknown) => Promise<void>,
  encodeImages: null as unknown as (images: unknown) => Promise<unknown>,
  readClipboardImage: null as unknown as () => Promise<unknown>,
  openExternalUrl: null as unknown as (url: string) => Promise<void>,
  focusWithRetries: null as unknown as (input: {
    focus: () => void;
    isFocused: () => boolean;
  }) => void,
  runtimeStore: null as unknown,
  commandHintProps: null as unknown,
  featureCommands: null as unknown,
}));

vi.mock("./input/input", async () => {
  const ReactModule = await import("react");
  return {
    MessageInput: ReactModule.forwardRef(function MessageInputStub(
      props: MessageInputProps,
      ref: React.Ref<MessageInputRef>,
    ) {
      h.inputProps = props;
      ReactModule.useImperativeHandle(ref, () => ({
        focus: () => h.editor.focus(),
        blur: () => h.editor.blur(),
        getText: () => h.editor.text,
        getInputSnapshot: () => ({ text: h.editor.text, selection: h.editor.selection }),
        replaceText: (text, selection) => {
          h.editor.text = text;
          h.editor.selection = selection ?? { start: text.length, end: text.length };
          props.onChangeText(text);
        },
        runKeyboardAction: (action) => h.editor.runKeyboardAction(action),
        getNativeElement: () => h.editor.element,
      }));
      return (
        <div data-testid="message-input">
          <div data-testid="slot-error">{props.submissionError}</div>
          <div data-testid="slot-attachments">{props.attachmentSlot}</div>
          <div data-testid="slot-hint">{props.inputHint}</div>
          <div data-testid="slot-placeholder-suffix">{props.placeholderSuffix}</div>
          <div data-testid="slot-left">{props.leftContent}</div>
          <div data-testid="slot-before-voice">{props.beforeVoiceContent}</div>
          <div data-testid="slot-right">{props.rightContent}</div>
          <div data-testid="slot-active-action">{props.activeActionContent}</div>
        </div>
      );
    }),
  };
});

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => h.client,
  useHostRuntimeIsConnected: () => h.isConnected,
  useHostRuntimeAgentDirectoryStatus: () => "ready",
  getHostRuntimeStore: () => h.runtimeStore,
}));
vi.mock("@/hooks/use-daemon-config", () => ({ useDaemonConfig: () => ({ config: undefined }) }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: h.toastError }) }));
vi.mock("@/contexts/voice-context", () => ({ useVoiceOptional: () => h.voice }));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { sendBehavior: h.sendBehavior } }),
}));
vi.mock("@/hooks/use-shortcut-keys", () => ({
  useShortcutKeys: (id: string) => h.shortcuts[id] ?? null,
}));
vi.mock("@/hooks/use-is-dictation-ready", () => ({ useIsDictationReady: () => true }));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({
  useKeyboardActionHandler: (input: unknown) => {
    h.keyboard = input;
  },
}));
vi.mock("@/hooks/use-agent-autocomplete", () => ({
  useAgentAutocomplete: (input: unknown) => {
    h.autocompleteInput = input;
    return h.autocompleteResult;
  },
}));
vi.mock("@/hooks/use-file-picker", () => ({
  useFilePicker: () => ({ pickFiles: () => h.pickFiles() }),
}));
vi.mock("@/hooks/use-image-attachment-picker", () => ({
  useImageAttachmentPicker: () => ({
    pickImages: () => h.pickImages(),
    takePhoto: () => h.takePhoto(),
  }),
}));
vi.mock("@/components/file-drop/use-file-drop", () => ({
  useFileDrop: (sink: unknown, options: unknown) => {
    h.fileDrop = sink;
    h.fileDropOptions = options;
  },
}));
vi.mock("@/git/use-status-query", () => ({
  useCheckoutStatusQuery: () => ({ status: h.remoteUrl ? { remoteUrl: h.remoteUrl } : null }),
}));
vi.mock("@/git/use-pr-status-query", () => ({
  useCheckoutPrStatusQuery: (input: unknown) => {
    h.prStatusInput = input;
    return { forge: h.forge };
  },
}));
vi.mock("@/git/use-forge-search-query", () => ({
  useForgeSearchQuery: (input: unknown) => {
    h.forgeSearchInput = input;
    return h.forgeSearchResult;
  },
}));
vi.mock("./forge-auto-attach", () => ({
  useComposerForgeAutoAttach: (input: unknown) => {
    h.forgeBindingInput = input;
    return {
      isResolving: h.forgeResolving,
      markForgeAttachmentRemoved: (attachment: unknown) => h.markForgeAttachmentRemoved(attachment),
    };
  },
}));
vi.mock("@/attachments/service", () => ({
  persistAttachmentFromBlob: (input: unknown) => h.persistFromBlob(input),
  persistAttachmentFromDataUrl: (input: unknown) => h.persistFromDataUrl(input),
  persistAttachmentFromFileUri: (input: unknown) => h.persistFromFileUri(input),
  deleteAttachments: (input: unknown) => h.deleteAttachments(input),
}));
vi.mock("@/attachments/gc-retention", () => ({
  retainAttachmentForGarbageCollection: () => () => undefined,
}));
vi.mock("@/attachments/encode-images", () => ({
  encodeImages: (images: unknown) => h.encodeImages(images),
}));
vi.mock("@/attachments/use-attachment-preview-url", () => ({
  useAttachmentPreviewUrl: (metadata: AttachmentMetadata) => `preview://${metadata.id}`,
}));
vi.mock("./clipboard-image", () => ({ readClipboardImage: () => h.readClipboardImage() }));
vi.mock("@/utils/open-external-url", () => ({
  openExternalUrl: (url: string) => h.openExternalUrl(url),
}));
vi.mock("@/utils/web-focus", () => ({
  focusWithRetries: (input: { focus: () => void; isFocused: () => boolean }) =>
    h.focusWithRetries(input),
}));
vi.mock("@/constants/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/platform")>();
  return {
    ...actual,
    get isNative() {
      return h.native;
    },
    get isWeb() {
      return !h.native;
    },
  };
});
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => h.compact,
}));
vi.mock("@/components/provider-side-questions", () => ({
  BtwPanel: (props: {
    opened: boolean;
    disabled: boolean;
    request: { question: string; key: number } | null;
    onRequestConsumed: (key: number) => void;
    onOpenedChange: (opened: boolean) => void;
  }) => (
    <div
      data-testid="btw-panel"
      data-opened={String(props.opened)}
      data-disabled={String(props.disabled)}
      data-question={props.request?.question ?? ""}
    >
      <button
        data-testid="btw-consume"
        onClick={() => props.request && props.onRequestConsumed(props.request.key)}
      />
      <button data-testid="btw-close" onClick={() => props.onOpenedChange(false)} />
    </div>
  ),
}));
vi.mock("@/components/attachment-lightbox", () => ({
  AttachmentLightbox: (props: {
    source: { metadata: AttachmentMetadata } | null;
    onClose: () => void;
  }) =>
    props.source ? (
      <div data-testid="lightbox" data-attachment={props.source.metadata.id}>
        <button data-testid="lightbox-close" onClick={props.onClose} />
      </div>
    ) : null,
}));
vi.mock("@/components/context-window-meter", () => ({
  ContextWindowMeter: (props: {
    maxTokens: number | null;
    usedTokens: number | null;
    totalCostUsd: number | null;
    glyphSize: number;
  }) => (
    <div
      data-testid="context-meter"
      data-max={String(props.maxTokens)}
      data-used={String(props.usedTokens)}
      data-cost={String(props.totalCostUsd)}
      data-glyph={String(props.glyphSize)}
    />
  ),
}));
vi.mock("@/components/ui/autocomplete-popover", () => ({
  AutocompletePopover: (props: {
    visible: boolean;
    options: { id: string; label: string }[];
    onSelect: (option: { id: string; label: string }) => void;
  }) =>
    props.visible ? (
      <div data-testid="autocomplete">
        {props.options.map((option) => (
          <button
            key={option.id}
            data-testid={`autocomplete-${option.id}`}
            onClick={() => props.onSelect(option)}
          >
            {option.label}
          </button>
        ))}
      </div>
    ) : null,
}));
vi.mock("@/components/ui/combobox", () => ({
  Combobox: (props: {
    open: boolean;
    title: string;
    searchPlaceholder: string;
    emptyText: string;
    options: { id: string; label: string; description?: string }[];
    onOpenChange: (open: boolean) => void;
    onSearchQueryChange: (query: string) => void;
    renderOption: (input: {
      option: { id: string; label: string };
      selected: boolean;
      active: boolean;
    }) => ReactNode;
  }) =>
    props.open ? (
      <div data-testid="forge-picker" data-title={props.title}>
        <input
          data-testid="forge-picker-search"
          placeholder={props.searchPlaceholder}
          onChange={(event) => props.onSearchQueryChange(event.target.value)}
        />
        <button data-testid="forge-picker-dismiss" onClick={() => props.onOpenChange(false)} />
        {props.options.length === 0 ? (
          <p data-testid="forge-picker-empty">{props.emptyText}</p>
        ) : null}
        {props.options.map((option) =>
          props.renderOption({ option, selected: false, active: false }),
        )}
        {props.renderOption({
          option: { id: "issue:404", label: "missing" },
          selected: false,
          active: false,
        })}
      </div>
    ) : null,
  ComboboxItem: (props: {
    testID: string;
    label: string;
    selected: boolean;
    onPress: () => void;
    leadingSlot: ReactNode;
  }) => (
    <button data-testid={props.testID} aria-selected={props.selected} onClick={props.onPress}>
      {props.leadingSlot}
      {props.label}
    </button>
  ),
}));
vi.mock("@/composer/agent-controls", () => ({
  AgentControls: (props: {
    agentId: string;
    onDropdownClose: () => void;
    isCompactLayout: boolean;
  }) => (
    <button
      data-testid="agent-controls"
      data-agent={props.agentId}
      data-compact={String(props.isCompactLayout)}
      onClick={props.onDropdownClose}
    />
  ),
  DraftAgentControls: (props: { selectedProvider: string; isCompactLayout: boolean }) => (
    <div
      data-testid="draft-agent-controls"
      data-provider={props.selectedProvider}
      data-compact={String(props.isCompactLayout)}
    />
  ),
}));
vi.mock("@/composer/agent-controls/features-menu", async () => {
  const ReactModule = await import("react");
  return {
    ComposerFeatureCommandsProvider: (props: { value: unknown; children: ReactNode }) => {
      h.featureCommands = props.value;
      return ReactModule.createElement(ReactModule.Fragment, null, props.children);
    },
  };
});
vi.mock("@/composer/command-argument-hint-view", () => ({
  CommandArgumentHint: (props: unknown) => {
    h.commandHintProps = props;
    return <span data-testid="command-hint" />;
  },
})); // The shared icon stub has no entry for these two, which the context pills render.
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  MessageSquareCode: () => null,
  MousePointer2: () => null,
}));

interface TextStore {
  getSnapshot: () => string;
  subscribe: (listener: () => void) => () => void;
  set: (text: string) => void;
}

function createTextStore(initial = ""): TextStore {
  let text = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => text,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (next) => {
      text = next;
      for (const listener of listeners) listener();
    },
  };
}

type ComposerProps = ComponentProps<typeof Composer>;

interface ClientMock {
  isConnected: boolean;
  sendAgentMessage: ReturnType<typeof vi.fn>;
  uploadFile: ReturnType<typeof vi.fn>;
  cancelAgent: ReturnType<typeof vi.fn>;
  listCommands: ReturnType<typeof vi.fn>;
  getLastServerInfoMessage: ReturnType<typeof vi.fn>;
}

function createClient(): ClientMock {
  return {
    isConnected: true,
    sendAgentMessage: vi.fn(async () => undefined),
    uploadFile: vi.fn(),
    cancelAgent: vi.fn(async () => undefined),
    listCommands: vi.fn(async () => ({
      commands: [],
      ownershipApplicable: true,
      ownershipComplete: true,
      error: null,
    })),
    getLastServerInfoMessage: vi.fn(() => ({ features: {} })),
  };
}

function image(id: string): AttachmentMetadata {
  return {
    id,
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: id,
    fileName: `${id}.png`,
    createdAt: 1,
  };
}

function forgeItem(overrides: Partial<ForgeSearchItem> = {}): ForgeSearchItem {
  return {
    kind: "change_request",
    number: 12,
    title: "Fix the composer",
    url: "https://example.test/pull/12",
    state: "open",
    body: null,
    labels: [],
    baseRefName: null,
    headRefName: null,
    ...overrides,
  } as ForgeSearchItem;
}

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: AGENT,
    serverId: SERVER,
    provider: "claude",
    status: "idle",
    cwd: "/repo",
    model: "sonnet",
    capabilities: { supportsRealtimeVoice: false },
    ...overrides,
  } as unknown as Agent;
}

function seedAgent(overrides: Partial<Agent> = {}): void {
  act(() => {
    useSessionStore.getState().setAgents(SERVER, new Map([[AGENT, agent(overrides)]]));
  });
}

function runTurn(turn: { cancelling?: boolean } = {}): Partial<Agent> {
  return {
    turn: {
      phase: "open",
      turnId: "turn-1",
      startedAt: null,
      cancellationRequestId: turn.cancelling ? 7 : null,
    },
  } as Partial<Agent>;
}

interface Harness {
  text: TextStore;
  attachments: () => UserComposerAttachment[];
  clearDraft: ReturnType<typeof vi.fn>;
  queryClient: QueryClient;
  rerender: (overrides?: Partial<ComposerProps>) => void;
  input: () => MessageInputProps;
  unmount: () => void;
}

function mount(
  overrides: Partial<ComposerProps> = {},
  initial: { text?: string; wrap?: (composer: React.ReactElement) => React.ReactElement } = {},
): Harness {
  const text = createTextStore(initial.text ?? "");
  h.editor.text = text.getSnapshot();
  let attachments: UserComposerAttachment[] = overrides.attachments ?? [];
  const clearDraft = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const textReplacement: TextReplacement = { kind: "initial", key: "initial", text: "" };
  let latest: Partial<ComposerProps> = overrides;
  let view: ReturnType<typeof render> | null = null;
  const wrap = initial.wrap ?? ((composer: React.ReactElement) => composer);

  function element(): React.ReactElement {
    return wrap(
      <QueryClientProvider client={queryClient}>
        <Composer
          agentId={AGENT}
          serverId={SERVER}
          isPaneFocused
          textSource={text}
          onChangeText={text.set}
          textReplacement={textReplacement}
          cwd="/repo"
          clearDraft={clearDraft}
          {...latest}
          attachments={attachments}
          onChangeAttachments={(updater) => {
            attachments = typeof updater === "function" ? updater(attachments) : updater;
            view?.rerender(element());
          }}
        />
      </QueryClientProvider>,
    );
  }

  view = render(element());
  return {
    text,
    attachments: () => attachments,
    clearDraft,
    queryClient,
    rerender: (next = {}) => {
      latest = { ...latest, ...next };
      if (next.attachments) attachments = next.attachments;
      view?.rerender(element());
    },
    input: () => h.inputProps as MessageInputProps,
    unmount: () => view?.unmount(),
  };
}

function type(harness: Harness, value: string): void {
  act(() => {
    h.editor.text = value;
    harness.text.set(value);
  });
}

async function submit(harness: Harness, textValue: string, forceSend?: boolean): Promise<void> {
  type(harness, textValue);
  await act(async () => {
    harness.input().onSubmit({ text: textValue, attachments: [], cwd: "/repo", forceSend });
  });
}

function queued(): { id: string; text: string; attachments: unknown[] }[] {
  return useSessionStore.getState().sessions[SERVER]?.queuedMessages.get(AGENT) ?? [];
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.inputProps = null;
  h.editor.text = "";
  h.editor.selection = { start: 0, end: 0 };
  h.editor.focus = vi.fn();
  h.editor.blur = vi.fn();
  h.editor.runKeyboardAction = vi.fn(() => false);
  h.editor.element = null;
  h.client = createClient();
  h.isConnected = true;
  h.compact = false;
  h.native = false;
  h.toastError = vi.fn();
  h.voice = null;
  h.sendBehavior = "interrupt";
  h.shortcuts = {};
  h.keyboard = null;
  h.autocompleteInput = null;
  h.autocompleteResult = {
    isVisible: false,
    options: [],
    selectedIndex: 0,
    isLoading: false,
    errorMessage: undefined,
    loadingText: "Loading",
    emptyText: "Nothing",
    onKeyPress: vi.fn(() => false),
    onSelectOption: vi.fn(),
  };
  h.fileDrop = null;
  h.fileDropOptions = null;
  h.pickImages = vi.fn(async () => null);
  h.takePhoto = vi.fn(async () => null);
  h.pickFiles = vi.fn(async () => null);
  h.remoteUrl = null;
  h.forge = "github";
  h.prStatusInput = null;
  h.forgeSearchInput = null;
  h.forgeSearchResult = { data: undefined, isFetching: false };
  h.forgeBindingInput = null;
  h.forgeResolving = false;
  h.markForgeAttachmentRemoved = vi.fn();
  h.persistFromBlob = vi.fn(async () => image("blob-image"));
  h.persistFromDataUrl = vi.fn(async () => image("data-image"));
  h.persistFromFileUri = vi.fn(async () => image("file-image"));
  h.deleteAttachments = vi.fn(async () => undefined);
  h.encodeImages = vi.fn(async () => []);
  h.readClipboardImage = vi.fn(async () => null);
  h.openExternalUrl = vi.fn(async () => undefined);
  h.focusWithRetries = vi.fn((input) => input.focus());
  h.runtimeStore = {
    getClient: vi.fn(() => h.client),
    refreshAgentSnapshot: vi.fn(async () => undefined),
    beginAgentCancellation: vi.fn(() => 3),
    settleAgentCancellation: vi.fn(),
  };
  h.commandHintProps = null;
  h.featureCommands = null;
  useSessionStore.getState().initializeSession(SERVER, null as unknown as DaemonClient);
  usePanelStore.setState({ mobilePanel: { target: "agent", revision: 0 } });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER);
  resetWorkspaceAttachmentsStore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function clientMock(): ClientMock {
  return h.client as ClientMock;
}

describe("Composer sending", () => {
  it("sends the message to the agent, clears the draft and records the submission", async () => {
    seedAgent();
    const onMessageSent = vi.fn();
    const onAttentionPromptSend = vi.fn();
    const harness = mount({ onMessageSent, onAttentionPromptSend });

    await submit(harness, "  hello agent  ");

    expect(clientMock().sendAgentMessage).toHaveBeenCalledTimes(1);
    const [agentId, sentText, options] = clientMock().sendAgentMessage.mock.calls[0];
    expect(agentId).toBe(AGENT);
    expect(sentText).toBe("hello agent");
    expect(options).toMatchObject({ activeTurnBehavior: "interrupt", images: [], attachments: [] });
    expect(typeof options.messageId).toBe("string");
    expect(onMessageSent).toHaveBeenCalledTimes(1);
    expect(onAttentionPromptSend).toHaveBeenCalledTimes(1);
    expect(harness.text.getSnapshot()).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("steers the active turn when the user prefers steering", async () => {
    h.sendBehavior = "steer";
    seedAgent(runTurn());
    const harness = mount();

    await submit(harness, "change course", true);

    const options = clientMock().sendAgentMessage.mock.calls[0][2];
    expect(options.activeTurnBehavior).toBe("steer");
    expect(harness.input().defaultSendBehavior).toBe("steer");
  });

  it("hands the message to the parent instead of the agent when the parent owns submission", async () => {
    const onSubmitMessage = vi.fn(async () => undefined);
    const harness = mount({ onSubmitMessage, cwd: "/elsewhere" });

    await submit(harness, "start a workspace");

    expect(onSubmitMessage).toHaveBeenCalledWith({
      text: "start a workspace",
      attachments: [],
      cwd: "/elsewhere",
    });
    expect(clientMock().sendAgentMessage).not.toHaveBeenCalled();
  });

  it("keeps the text and clears the draft once sent when the parent locks the composer", async () => {
    const onSubmitMessage = vi.fn(async () => undefined);
    const harness = mount({ onSubmitMessage, submitBehavior: "preserve-and-lock" });

    await submit(harness, "create it");

    expect(harness.text.getSnapshot()).toBe("create it");
    expect(harness.clearDraft).toHaveBeenCalledWith("sent");
    expect(harness.input().preserveHeightOnSubmit).toBe(true);
  });

  it("restores the message ahead of newer text and reports the failure when the send fails", async () => {
    seedAgent();
    let rejectSend: (error: Error) => void = () => undefined;
    clientMock().sendAgentMessage.mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSend = reject;
        }),
    );
    const picture: UserComposerAttachment = { kind: "image", metadata: image("pic") };
    const harness = mount({ attachments: [picture] });

    await submit(harness, "first try");
    expect(harness.text.getSnapshot()).toBe("");
    expect(harness.input().isSubmitLoading).toBe(true);
    type(harness, "typed meanwhile");
    await act(async () => {
      rejectSend(new Error("host went away"));
    });

    expect((await screen.findAllByRole("alert"))[0].textContent).toBe("host went away");
    expect(harness.text.getSnapshot()).toBe("first try\n\ntyped meanwhile");
    expect(harness.attachments()).toEqual([picture]);
    expect(harness.input().isSubmitLoading).toBe(false);
  });

  it("does not restore a message the host already delivered", async () => {
    seedAgent();
    const delivered = new Error("lost the acknowledgement");
    markDeliveredSendError(delivered);
    const onSubmitMessage = vi.fn(async () => {
      throw delivered;
    });
    const harness = mount({ onSubmitMessage });

    await submit(harness, "already there");

    expect((await screen.findAllByRole("alert"))[0].textContent).toBe("lost the acknowledgement");
    expect(harness.text.getSnapshot()).toBe("");
  });

  it("reports a disconnected host instead of sending when there is no client", async () => {
    h.client = null;
    seedAgent();
    const harness = mount();

    await submit(harness, "anyone there?");

    expect((await screen.findAllByRole("alert"))[0].textContent).toBe("Host is not connected");
    expect(harness.text.getSnapshot()).toBe("anyone there?");
  });

  it("blurs the editor on submit when the host asks for it", async () => {
    seedAgent();
    const harness = mount({ blurOnSubmit: true });

    await submit(harness, "done typing");

    expect(h.editor.blur).toHaveBeenCalledTimes(1);
  });

  it("ignores an empty submission", async () => {
    seedAgent();
    const harness = mount();

    await submit(harness, "   ");

    expect(clientMock().sendAgentMessage).not.toHaveBeenCalled();
    expect(harness.input().isSubmitLoading).toBe(false);
  });

  it("offers the conversation's typed prompts for arrow-key recall, oldest first", () => {
    seedAgent();
    const timestamp = new Date(0);
    act(() => {
      useSessionStore.getState().setAgentStreamState(SERVER, AGENT, {
        tail: [
          createUserMessage({ id: "u1", text: "first prompt", timestamp }),
          { kind: "assistant_message", id: "a1", text: "an answer", timestamp },
          createUserMessage({
            id: "u2",
            text: "run the nightly check",
            timestamp,
            origin: { kind: "schedule", scheduleId: "s1", runId: "r1" },
          }),
        ],
        head: [createUserMessage({ id: "u3", text: "second prompt", timestamp })],
      });
    });
    const harness = mount();

    expect(harness.input().getPromptHistory?.()).toEqual(["first prompt", "second prompt"]);
  });

  it("sends workspace context with the message and drops it once sent", async () => {
    seedAgent();
    const scopeKey = "scope-1";
    useWorkspaceAttachmentsStore.getState().addWorkspaceAttachment({
      scopeKey,
      attachment: {
        kind: "forge.change_request_comment",
        id: "comment-1",
        title: "Review comment",
        text: "please rename this",
      },
    });
    const harness = mount({ attachmentScopeKeys: [scopeKey] });
    expect(screen.getByTestId("composer-review-attachment-pill")).toBeTruthy();

    await submit(harness, "address the comment");

    expect(clientMock().sendAgentMessage).toHaveBeenCalledTimes(1);
    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeKey] ?? []).toEqual([]);
    expect(screen.queryByTestId("composer-review-attachment-pill")).toBeNull();
  });
});

describe("Composer queueing", () => {
  it("queues a message typed while the agent is running and clears the composer", async () => {
    seedAgent(runTurn());
    const harness = mount();

    await submit(harness, "next step");

    expect(clientMock().sendAgentMessage).not.toHaveBeenCalled();
    expect(queued().map((item) => item.text)).toEqual(["next step"]);
    expect(harness.text.getSnapshot()).toBe("");
    expect(screen.getByText("next step")).toBeTruthy();
  });

  it("queues through the explicit queue action and ignores an empty one", async () => {
    seedAgent(runTurn());
    const picture: UserComposerAttachment = { kind: "image", metadata: image("pic") };
    const harness = mount({ attachments: [picture] });

    type(harness, "later");
    act(() => {
      harness.input().onQueue?.({ text: "later", attachments: [], cwd: "/repo" });
    });

    expect(queued()).toHaveLength(1);
    expect(queued()[0]).toMatchObject({ text: "later", attachments: [picture] });
    expect(harness.attachments()).toEqual([]);

    act(() => {
      harness.input().onQueue?.({ text: "   ", attachments: [], cwd: "/repo" });
    });
    expect(queued()).toHaveLength(1);
  });

  it("pulls a queued message back in front of the current draft for editing", async () => {
    seedAgent(runTurn());
    const picture: UserComposerAttachment = { kind: "image", metadata: image("pic") };
    const harness = mount({ attachments: [picture] });
    await submit(harness, "queued thought");
    type(harness, "new thought");

    fireEvent.click(screen.getByRole("button", { name: "Edit queued message" }));

    expect(queued()).toEqual([]);
    expect(harness.text.getSnapshot()).toBe("queued thought\n\nnew thought");
    expect(harness.attachments()).toEqual([picture]);
  });

  it("returns queued workspace context to the draft scope when the message is edited", async () => {
    seedAgent(runTurn());
    const scopeKey = "scope-1";
    const context = {
      kind: "forge.change_request_comment" as const,
      id: "comment-1",
      title: "Review comment",
      text: "please rename this",
    };
    useWorkspaceAttachmentsStore
      .getState()
      .addWorkspaceAttachment({ scopeKey, attachment: context });
    const harness = mount({ attachmentScopeKeys: [scopeKey] });
    await submit(harness, "about that comment");
    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeKey] ?? []).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Edit queued message" }));

    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeKey]).toEqual([context]);
  });

  it("sends a queued message immediately on request", async () => {
    seedAgent(runTurn());
    const harness = mount();
    await submit(harness, "do this now");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send queued message now" }));
    });

    expect(clientMock().sendAgentMessage.mock.calls[0][1]).toBe("do this now");
    expect(queued()).toEqual([]);
  });

  it("puts a queued message back and shows the error when sending it now fails", async () => {
    seedAgent(runTurn());
    clientMock().sendAgentMessage.mockRejectedValue(new Error("still busy"));
    const harness = mount();
    await submit(harness, "do this now");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send queued message now" }));
    });

    expect((await screen.findAllByRole("alert"))[0].textContent).toBe("still busy");
    expect(queued().map((item) => item.text)).toEqual(["do this now"]);
  });

  it("does not queue behind a pending permission prompt", () => {
    h.sendBehavior = "queue";
    seedAgent(runTurn());
    const harness = mount();
    expect(harness.input().defaultSendBehavior).toBe("queue");

    act(() => {
      useSessionStore.getState().setPendingPermissions(
        SERVER,
        new Map([
          ["other", { key: "other", agentId: "someone-else", request: {} as never }],
          ["mine", { key: "mine", agentId: AGENT, request: {} as never }],
        ]),
      );
    });

    expect(harness.input().defaultSendBehavior).not.toBe("queue");
  });
});

describe("Composer cancellation", () => {
  it("offers a stop button while the agent runs and cancels the agent", async () => {
    h.shortcuts = { "agent-interrupt": [["Escape"]] };
    seedAgent(runTurn());
    mount();

    const stop = screen.getByRole("button", { name: "Stop agent" });
    await act(async () => {
      fireEvent.click(stop);
    });

    const store = h.runtimeStore as {
      beginAgentCancellation: ReturnType<typeof vi.fn>;
      settleAgentCancellation: ReturnType<typeof vi.fn>;
      refreshAgentSnapshot: ReturnType<typeof vi.fn>;
    };
    expect(clientMock().cancelAgent).toHaveBeenCalledWith(AGENT);
    expect(store.beginAgentCancellation).toHaveBeenCalledWith(SERVER, AGENT);
    expect(store.refreshAgentSnapshot).toHaveBeenCalledWith(SERVER, AGENT);
    expect(store.settleAgentCancellation).toHaveBeenCalledWith(SERVER, AGENT, 3);
    expect(h.editor.focus).toHaveBeenCalled();
  });

  it("shows the cancelling state and reports a failed cancellation", async () => {
    seedAgent(runTurn());
    clientMock().cancelAgent.mockRejectedValue("the host refused");
    const harness = mount();

    await act(async () => {
      harness.input().onSubmitLoadingPress?.();
    });
    expect(h.toastError).toHaveBeenCalledWith("the host refused");

    seedAgent(runTurn({ cancelling: true }));
    const cancelling = screen.getByRole("button", { name: "Canceling agent" });
    expect(cancelling.getAttribute("aria-disabled")).toBe("true");
  });

  it("stays quiet when a failed cancellation carries no message", async () => {
    seedAgent(runTurn());
    clientMock().cancelAgent.mockRejectedValue({ code: 500 });
    const harness = mount();

    await act(async () => {
      harness.input().onSubmitLoadingPress?.();
    });

    const store = h.runtimeStore as { settleAgentCancellation: ReturnType<typeof vi.fn> };
    await waitFor(() =>
      expect(store.settleAgentCancellation).toHaveBeenCalledWith(SERVER, AGENT, 3),
    );
    expect(h.toastError).not.toHaveBeenCalled();
  });

  it("does not cancel anything while the agent is idle", () => {
    seedAgent();
    const harness = mount();

    expect(harness.input().onSubmitLoadingPress).toBeUndefined();
    expect(clientMock().cancelAgent).not.toHaveBeenCalled();
  });
});

interface KeyboardRegistration {
  enabled: boolean;
  priority: number;
  actions: string[];
  isActive: () => boolean;
  handle: (action: { id: string }) => boolean;
}

function keyboard(): KeyboardRegistration {
  return h.keyboard as KeyboardRegistration;
}

describe("Composer keyboard actions", () => {
  it("interrupts the running agent, preferring to cancel an active dictation", async () => {
    seedAgent(runTurn());
    mount();

    h.editor.runKeyboardAction = vi.fn((action) => action === "dictation-cancel");
    expect(keyboard().handle({ id: "agent.interrupt" })).toBe(true);
    expect(clientMock().cancelAgent).not.toHaveBeenCalled();

    h.editor.runKeyboardAction = vi.fn(() => false);
    await act(async () => {
      expect(keyboard().handle({ id: "agent.interrupt" })).toBe(true);
    });
    expect(clientMock().cancelAgent).toHaveBeenCalledWith(AGENT);
  });

  it("leaves interrupt unhandled when no agent is running", () => {
    seedAgent();
    mount();

    expect(keyboard().handle({ id: "agent.interrupt" })).toBe(false);
  });

  it("focuses the editor and forwards input shortcuts to it", () => {
    seedAgent();
    mount();
    h.editor.element = document.createElement("textarea");

    expect(keyboard().handle({ id: "message-input.focus" })).toBe(true);
    expect(h.editor.focus).toHaveBeenCalledTimes(1);
    const { isFocused } = (h.focusWithRetries as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(isFocused()).toBe(false);

    h.editor.runKeyboardAction = vi.fn(() => false);
    expect(keyboard().handle({ id: "message-input.send" })).toBe(false);
    expect(keyboard().handle({ id: "message-input.dictation-confirm" })).toBe(false);
    expect(keyboard().handle({ id: "message-input.dictation-toggle" })).toBe(true);
    expect(keyboard().handle({ id: "message-input.dictation-cancel" })).toBe(true);
    expect(keyboard().handle({ id: "message-input.voice-toggle" })).toBe(true);
    expect(keyboard().handle({ id: "message-input.voice-mute-toggle" })).toBe(false);
    expect((h.editor.runKeyboardAction as ReturnType<typeof vi.fn>).mock.calls).toEqual([
      ["send"],
      ["dictation-confirm"],
      ["dictation-toggle"],
      ["dictation-cancel"],
      ["voice-toggle"],
      ["voice-mute-toggle"],
    ]);
    expect(keyboard().handle({ id: "workspace.unrelated" })).toBe(false);
  });

  it("raises its priority while the editor has focus and reports attention", () => {
    seedAgent();
    const onAttentionInputFocus = vi.fn();
    const harness = mount({ onAttentionInputFocus });
    expect(keyboard().priority).toBe(100);

    act(() => harness.input().onFocusChange?.(true));
    expect(keyboard().priority).toBe(200);
    expect(onAttentionInputFocus).toHaveBeenCalledTimes(1);

    act(() => harness.input().onFocusChange?.(false));
    expect(keyboard().priority).toBe(100);
    expect(onAttentionInputFocus).toHaveBeenCalledTimes(1);
  });

  it("gives up keyboard input while a compact overlay panel covers the pane", () => {
    seedAgent();
    h.compact = true;
    h.autocompleteResult = {
      ...(h.autocompleteResult as object),
      isVisible: true,
      options: [{ id: "one", label: "One" }],
    };
    mount();
    expect(keyboard().enabled).toBe(true);
    expect(keyboard().isActive()).toBe(true);
    expect(screen.getByTestId("autocomplete")).toBeTruthy();

    act(() => {
      usePanelStore.setState({ mobilePanel: { target: "agent-list", revision: 1 } });
    });

    expect(keyboard().enabled).toBe(false);
    expect(keyboard().handle({ id: "message-input.focus" })).toBe(false);
    expect(screen.queryByTestId("autocomplete")).toBeNull();
  });
});

function menuItem(harness: Harness, id: string) {
  const item = harness.input().attachmentMenuItems.find((entry) => entry.id === id);
  if (!item) throw new Error(`attachment menu item ${id} is not offered`);
  return item;
}

function selectedFile(fileName: string, bytes = new Uint8Array([1, 2, 3])) {
  return { fileName, mimeType: "text/plain", readBytes: vi.fn(async () => bytes) };
}

// jsdom's File cannot read its own bytes.
function webFile(name: string, type: string): File {
  return Object.assign(new File(["content"], name, { type }), {
    arrayBuffer: async () => new Uint8Array([9, 8, 7]).buffer,
  });
}

function uploaded(fileName: string) {
  return {
    requestId: "request",
    file: {
      type: "uploaded_file" as const,
      id: `file-${fileName}`,
      fileName,
      mimeType: "text/plain",
      size: 3,
      path: `/uploads/${fileName}`,
    },
    error: null,
  };
}

describe("Composer attachment menu", () => {
  it("offers image, issue and file attachments on the web", () => {
    seedAgent();
    const harness = mount();

    expect(harness.input().attachmentMenuItems.map((item) => [item.id, item.label])).toEqual([
      ["image", "Add image"],
      ["github", "Add issue or PR"],
      ["file", "Upload file"],
    ]);
  });

  it("names the forge's own change request in the menu", () => {
    h.forge = "gitlab";
    seedAgent();
    const harness = mount();

    expect(menuItem(harness, "github").label).toBe("Add issue or MR");
  });

  it("attaches the images the user picks", async () => {
    seedAgent();
    h.pickImages = vi.fn(async () => [
      { source: { kind: "blob", blob: new Blob(["a"]) }, mimeType: "image/png", fileName: "a.png" },
      { source: { kind: "data_url", dataUrl: "data:image/png;base64,AA" }, mimeType: "image/png" },
      { source: { kind: "file_uri", uri: "file:///c.png" }, mimeType: "image/png" },
    ]);
    const harness = mount();

    await act(async () => menuItem(harness, "image").onSelect());

    await waitFor(() =>
      expect(harness.attachments()).toEqual([
        { kind: "image", metadata: image("blob-image") },
        { kind: "image", metadata: image("data-image") },
        { kind: "image", metadata: image("file-image") },
      ]),
    );
    expect(h.persistFromBlob).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: "image/png", fileName: "a.png" }),
    );
    expect(screen.getAllByTestId("composer-image-attachment-pill")).toHaveLength(3);
  });

  it("adds nothing when the image picker is dismissed", async () => {
    seedAgent();
    const harness = mount();

    await act(async () => menuItem(harness, "image").onSelect());

    expect(h.pickImages).toHaveBeenCalledTimes(1);
    expect(harness.attachments()).toEqual([]);
    expect(h.toastError).not.toHaveBeenCalled();
  });

  it("tells the user when a picked image cannot be saved", async () => {
    seedAgent();
    h.pickImages = vi.fn(async () => [
      { source: { kind: "blob", blob: new Blob(["a"]) }, mimeType: "image/png" },
    ]);
    h.persistFromBlob = vi.fn(async () => {
      throw new Error("disk full");
    });
    const harness = mount();

    await act(async () => menuItem(harness, "image").onSelect());

    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith("Failed to select image"));
    expect(harness.attachments()).toEqual([]);
  });

  it("uploads picked files, showing each as pending until the host has it", async () => {
    seedAgent();
    let finishUpload: (value: ReturnType<typeof uploaded>) => void = () => undefined;
    clientMock().uploadFile.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishUpload = resolve;
        }),
    );
    h.pickFiles = vi.fn(async () => [selectedFile("notes.txt")]);
    const harness = mount();

    await act(async () => menuItem(harness, "file").onSelect());

    const pending = await screen.findByTestId("composer-pending-file-attachment");
    expect(pending.textContent).toContain("notes.txt");
    expect(harness.input().isSubmitLoading).toBe(true);
    expect(h.fileDropOptions).toEqual({ disabled: true });

    await act(async () => finishUpload(uploaded("notes.txt")));

    await waitFor(() =>
      expect(screen.queryByTestId("composer-pending-file-attachment")).toBeNull(),
    );
    expect(clientMock().uploadFile).toHaveBeenCalledWith({
      fileName: "notes.txt",
      mimeType: "text/plain",
      bytes: new Uint8Array([1, 2, 3]),
    });
    expect(harness.attachments()).toEqual([
      { kind: "file", attachment: uploaded("notes.txt").file },
    ]);
    expect(screen.getByTestId("composer-file-attachment-pill").textContent).toContain("notes.txt");
    expect(harness.input().isSubmitLoading).toBe(false);
    expect(h.fileDropOptions).toEqual({ disabled: false });
  });

  it("keeps the files the host accepted and reports the one it refused", async () => {
    seedAgent();
    clientMock()
      .uploadFile.mockResolvedValueOnce(uploaded("one.txt"))
      .mockResolvedValueOnce({ requestId: "r", file: null, error: "quota exceeded" });
    h.pickFiles = vi.fn(async () => [selectedFile("one.txt"), selectedFile("two.txt")]);
    const harness = mount();

    await act(async () => menuItem(harness, "file").onSelect());

    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith("quota exceeded"));
    expect(harness.attachments()).toEqual([{ kind: "file", attachment: uploaded("one.txt").file }]);
    expect(screen.queryByTestId("composer-pending-file-attachment")).toBeNull();
  });

  it("reports a file that cannot be read without uploading anything", async () => {
    seedAgent();
    const unreadable = selectedFile("broken.txt");
    unreadable.readBytes.mockRejectedValue(new Error("permission denied"));
    h.pickFiles = vi.fn(async () => [unreadable]);
    const harness = mount();

    await act(async () => menuItem(harness, "file").onSelect());

    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith("permission denied"));
    expect(clientMock().uploadFile).not.toHaveBeenCalled();
    expect(harness.attachments()).toEqual([]);
  });

  it("reports a file picker failure and does nothing when it is dismissed", async () => {
    seedAgent();
    const harness = mount();

    await act(async () => menuItem(harness, "file").onSelect());
    expect(h.toastError).not.toHaveBeenCalled();

    h.pickFiles = vi.fn(async () => {
      throw "picker crashed";
    });
    await act(async () => menuItem(harness, "file").onSelect());

    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith("Failed to upload file"));
    expect(clientMock().uploadFile).not.toHaveBeenCalled();
  });
});

describe("Composer issue and change request picker", () => {
  const pull = forgeItem();
  const issue = forgeItem({ kind: "issue", number: 7, title: "Crash on launch" });

  it("searches the forge and attaches the chosen change request", () => {
    seedAgent();
    h.forgeSearchResult = { data: { items: [pull, issue] }, isFetching: false };
    const harness = mount();
    expect(screen.queryByTestId("forge-picker")).toBeNull();
    expect(h.forgeSearchInput).toMatchObject({ enabled: false });

    act(() => menuItem(harness, "github").onSelect());

    expect(screen.getByTestId("forge-picker").getAttribute("data-title")).toBe(
      "Attach issue or PR",
    );
    expect(h.forgeSearchInput).toMatchObject({ enabled: true, cwd: "/repo", query: "" });
    expect(h.prStatusInput).toMatchObject({ enabled: true });
    fireEvent.change(screen.getByTestId("forge-picker-search"), { target: { value: "  crash " } });
    expect(h.forgeSearchInput).toMatchObject({ query: "crash" });
    expect(screen.getByTestId("composer-github-option-change_request:12").textContent).toBe(
      "#12 Fix the composer",
    );
    expect(screen.getByTestId("composer-github-option-issue:7").textContent).toBe(
      "#7 Crash on launch",
    );

    fireEvent.click(screen.getByTestId("composer-github-option-change_request:12"));

    expect(harness.attachments()).toEqual([{ kind: "forge_change_request", item: pull }]);
    expect(screen.queryByTestId("forge-picker")).toBeNull();
    expect(h.forgeSearchInput).toMatchObject({ enabled: false, query: "" });
    const pill = screen.getByTestId("composer-github-attachment-pill");
    expect(pill.getAttribute("aria-label")).toBe("Open PR #12");
    expect(pill.textContent).toContain("Fix the composer");
    expect(pill.textContent).toContain("PR #12");
  });

  it("marks an attached item as selected and detaches it when chosen again", () => {
    seedAgent();
    h.forgeSearchResult = { data: { items: [pull, issue] }, isFetching: false };
    const attached: UserComposerAttachment = { kind: "forge_issue", item: issue };
    const harness = mount({ attachments: [attached] });
    expect(screen.getByTestId("composer-github-attachment-pill").getAttribute("aria-label")).toBe(
      "Open issue #7",
    );

    act(() => menuItem(harness, "github").onSelect());
    const option = screen.getByTestId("composer-github-option-issue:7");
    expect(option.getAttribute("aria-selected")).toBe("true");
    expect(
      screen.getByTestId("composer-github-option-change_request:12").getAttribute("aria-selected"),
    ).toBe("false");

    fireEvent.click(option);

    expect(harness.attachments()).toEqual([]);
    expect(h.markForgeAttachmentRemoved).toHaveBeenCalledWith(attached);
  });

  it("says whether it is still searching or found nothing, and forgets the query when dismissed", () => {
    seedAgent();
    h.forgeSearchResult = { data: undefined, isFetching: true };
    const harness = mount();
    act(() => menuItem(harness, "github").onSelect());
    expect(screen.getByTestId("forge-picker-empty").textContent).toBe("Searching...");

    h.forgeSearchResult = { data: { items: [] }, isFetching: false };
    fireEvent.change(screen.getByTestId("forge-picker-search"), { target: { value: "zzz" } });
    expect(screen.getByTestId("forge-picker-empty").textContent).toBe("No results found.");
    expect(h.forgeSearchInput).toMatchObject({ query: "zzz" });

    fireEvent.click(screen.getByTestId("forge-picker-dismiss"));

    expect(screen.queryByTestId("forge-picker")).toBeNull();
    expect(h.forgeSearchInput).toMatchObject({ query: "" });
  });

  it("does not ask the forge about change requests until the picker or an attachment needs it", () => {
    seedAgent();
    const harness = mount();
    expect(h.prStatusInput).toMatchObject({ enabled: false });

    harness.rerender({ attachments: [{ kind: "github_pr", item: pull }] });

    expect(h.prStatusInput).toMatchObject({ enabled: true });
  });
});

describe("Composer attachment tray", () => {
  it("opens an image in the lightbox and deletes it when removed", () => {
    seedAgent();
    const picture: UserComposerAttachment = { kind: "image", metadata: image("pic") };
    const harness = mount({ attachments: [picture] });

    fireEvent.click(screen.getByRole("button", { name: "Open image attachment" }));
    expect(screen.getByTestId("lightbox").getAttribute("data-attachment")).toBe("pic");
    fireEvent.click(screen.getByTestId("lightbox-close"));
    expect(screen.queryByTestId("lightbox")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Remove image attachment" }));

    expect(harness.attachments()).toEqual([]);
    expect(h.deleteAttachments).toHaveBeenCalledWith([image("pic")]);
    expect(screen.queryByTestId("composer-attachment-tray")).toBeNull();
  });

  it("opens a change request in the browser and remembers it was removed on purpose", () => {
    seedAgent();
    const pull: UserComposerAttachment = { kind: "forge_change_request", item: forgeItem() };
    const harness = mount({ attachments: [pull] });

    fireEvent.click(screen.getByRole("button", { name: "Open PR #12" }));
    expect(h.openExternalUrl).toHaveBeenCalledWith("https://example.test/pull/12");

    fireEvent.click(screen.getByRole("button", { name: "Remove PR #12" }));
    expect(h.markForgeAttachmentRemoved).toHaveBeenCalledWith(pull);
    expect(harness.attachments()).toEqual([]);
  });

  it("lists uploaded and workspace files by name and removes them without deleting anything", () => {
    seedAgent();
    const file: UserComposerAttachment = { kind: "file", attachment: uploaded("report.pdf").file };
    const workspaceFile: UserComposerAttachment = {
      kind: "workspace_file",
      path: "src/app/main.ts",
      selection: { kind: "line_range", startLine: 3, endLine: 9 },
    };
    const harness = mount({ attachments: [file, workspaceFile] });

    expect(screen.getByTestId("composer-file-attachment-pill").textContent).toContain("report.pdf");
    const workspacePill = screen.getByTestId("composer-workspace-file-attachment-pill");
    expect(workspacePill.getAttribute("aria-label")).toBe("main.ts");
    expect(workspacePill.textContent).toContain("main.ts");
    fireEvent.click(workspacePill);
    fireEvent.click(screen.getByTestId("composer-file-attachment-pill"));
    expect(screen.queryByTestId("lightbox")).toBeNull();
    expect(h.openExternalUrl).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole("button", { name: "Remove file attachment" })[0]);

    expect(harness.attachments()).toEqual([workspaceFile]);
    expect(h.deleteAttachments).not.toHaveBeenCalled();
  });

  it("opens a review attachment in its workspace and hides it from this message when removed", () => {
    seedAgent();
    const scopeKey = "scope-1";
    const review = {
      kind: "review" as const,
      reviewDraftKey: "review-key",
      commentCount: 2,
      attachment: {
        type: "review" as const,
        cwd: "/repo",
        mode: "uncommitted" as const,
        baseRef: null,
        comments: [],
      },
    };
    useWorkspaceAttachmentsStore
      .getState()
      .addWorkspaceAttachment({ scopeKey, attachment: review as never });
    const onOpenWorkspaceAttachment = vi.fn();
    mount({ attachmentScopeKeys: [scopeKey], onOpenWorkspaceAttachment });

    fireEvent.click(screen.getByRole("button", { name: "Open review attachment" }));
    expect(onOpenWorkspaceAttachment).toHaveBeenCalledWith(review);

    fireEvent.click(screen.getByRole("button", { name: "Remove review attachment" }));

    expect(screen.queryByTestId("composer-review-attachment-pill")).toBeNull();
    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeKey]).toEqual([review]);
    expect(h.deleteAttachments).not.toHaveBeenCalled();
  });

  it("removes captured context from the workspace when its pill is removed", () => {
    seedAgent();
    const scopeKey = "scope-1";
    useWorkspaceAttachmentsStore.getState().addWorkspaceAttachment({
      scopeKey,
      attachment: {
        kind: "chat_history",
        id: "history-1",
        attachment: { type: "text", mimeType: "text/plain", title: "Earlier chat", text: "..." },
        source: { serverId: SERVER, agentId: "other-agent" },
      } as never,
    });
    mount({ attachmentScopeKeys: [scopeKey] });
    expect(screen.getByTestId("composer-chat-history-attachment-pill")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remove chat history attachment" }));

    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeKey]).toBeUndefined();
    expect(screen.queryByTestId("composer-chat-history-attachment-pill")).toBeNull();
  });

  it("locks the attachments while the parent is submitting a preserved draft", () => {
    const picture: UserComposerAttachment = { kind: "image", metadata: image("pic") };
    const harness = mount({
      attachments: [picture],
      submitBehavior: "preserve-and-lock",
      isSubmitLoading: true,
      onSubmitMessage: vi.fn(async () => undefined),
    });

    fireEvent.click(screen.getByRole("button", { name: "Remove image attachment" }));

    expect(harness.attachments()).toEqual([picture]);
    expect(harness.input().disabled).toBe(true);
    expect(harness.input().isSubmitDisabled).toBe(true);
  });
});

describe("Composer pasted and dropped content", () => {
  it("saves images pasted through the native editor and holds submit until they are saved", async () => {
    seedAgent();
    let finishSave: (metadata: AttachmentMetadata) => void = () => undefined;
    h.persistFromFileUri = vi.fn(
      () =>
        new Promise((resolve) => {
          finishSave = resolve;
        }),
    );
    const harness = mount();

    act(() => {
      harness
        .input()
        .onPasteImages?.([
          { uri: "file:///tmp/pasted.png", mimeType: "image/png", fileName: "pasted.png" },
        ] as never);
    });
    await waitFor(() => expect(h.persistFromFileUri).toHaveBeenCalledTimes(1));
    expect(harness.input().isSubmitLoading).toBe(true);

    await act(async () => finishSave(image("pasted")));

    await waitFor(() => expect(harness.input().isSubmitLoading).toBe(false));
    expect(harness.attachments()).toEqual([{ kind: "image", metadata: image("pasted") }]);
  });

  it("reports a pasted image that cannot be saved and releases the submit gate", async () => {
    seedAgent();
    h.persistFromFileUri = vi.fn(async () => {
      throw new Error("no space");
    });
    const harness = mount();

    act(() => {
      harness
        .input()
        .onPasteImages?.([
          { uri: "file:///tmp/pasted.png", mimeType: "image/png", fileName: "pasted.png" },
        ] as never);
    });

    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith("Failed to paste image"));
    await waitFor(() => expect(harness.input().isSubmitLoading).toBe(false));
    expect(harness.attachments()).toEqual([]);
  });

  it("holds submit while a web paste is still being saved", async () => {
    seedAgent();
    const harness = mount();
    let finishSave: () => void = () => undefined;
    const save = new Promise<void>((resolve) => {
      finishSave = resolve;
    });

    act(() => harness.input().trackImagePasteSave?.(save));
    expect(harness.input().isSubmitLoading).toBe(true);

    await act(async () => finishSave());
    await waitFor(() => expect(harness.input().isSubmitLoading).toBe(false));
  });

  it("attaches dropped images and images added by the editor", () => {
    seedAgent();
    const harness = mount();
    const sink = h.fileDrop as { onFiles: (images: AttachmentMetadata[]) => void };

    act(() => sink.onFiles([image("dropped")]));
    act(() => harness.input().onAddImages?.([image("pasted")]));

    expect(harness.attachments()).toEqual([
      { kind: "image", metadata: image("dropped") },
      { kind: "image", metadata: image("pasted") },
    ]);
  });

  it("uploads dropped files but leaves dropped images to the image path", async () => {
    seedAgent();
    clientMock().uploadFile.mockResolvedValue(uploaded("log.txt"));
    const harness = mount();
    const sink = h.fileDrop as {
      onGenericFiles: (items: { kind: "web-file"; file: File }[]) => Promise<void>;
    };

    await act(async () => {
      await sink.onGenericFiles([{ kind: "web-file", file: webFile("photo.png", "image/png") }]);
    });
    expect(clientMock().uploadFile).not.toHaveBeenCalled();

    await act(async () => {
      await sink.onGenericFiles([{ kind: "web-file", file: webFile("log.txt", "text/plain") }]);
    });

    expect(clientMock().uploadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        fileName: "log.txt",
        mimeType: "text/plain",
        bytes: new Uint8Array([9, 8, 7]),
      }),
    );
    expect(harness.attachments()).toEqual([{ kind: "file", attachment: uploaded("log.txt").file }]);
  });

  it("reports a dropped file that fails to upload", async () => {
    seedAgent();
    clientMock().uploadFile.mockRejectedValue(new Error("socket closed"));
    const harness = mount();
    const sink = h.fileDrop as {
      onGenericFiles: (items: { kind: "web-file"; file: File }[]) => Promise<void>;
    };

    await act(async () => {
      await sink.onGenericFiles([{ kind: "web-file", file: webFile("log.txt", "text/plain") }]);
    });

    expect(h.toastError).toHaveBeenCalledWith("socket closed");
    expect(harness.attachments()).toEqual([]);
  });

  it("attaches a file dragged from this workspace and ignores one from another", () => {
    seedAgent();
    const harness = mount({ workspaceId: "workspace-1" });
    const sink = h.fileDrop as { onWorkspaceFile: (payload: unknown) => void };
    const attachment = {
      kind: "workspace_file" as const,
      path: "src/a.ts",
      selection: { kind: "whole_file" as const },
    };

    act(() =>
      sink.onWorkspaceFile({ version: 1, serverId: SERVER, workspaceId: "elsewhere", attachment }),
    );
    expect(harness.attachments()).toEqual([]);

    act(() =>
      sink.onWorkspaceFile({
        version: 1,
        serverId: SERVER,
        workspaceId: "workspace-1",
        attachment,
      }),
    );
    expect(harness.attachments()).toEqual([attachment]);
    expect(h.editor.focus).toHaveBeenCalledTimes(1);
  });

  it("ignores a dragged workspace file when the composer has no workspace", () => {
    seedAgent();
    const harness = mount();
    const sink = h.fileDrop as { onWorkspaceFile: (payload: unknown) => void };

    act(() =>
      sink.onWorkspaceFile({
        version: 1,
        serverId: SERVER,
        workspaceId: "workspace-1",
        attachment: { kind: "workspace_file", path: "a.ts", selection: { kind: "whole_file" } },
      }),
    );

    expect(harness.attachments()).toEqual([]);
  });

  it("inserts dropped directory paths at the caret", () => {
    seedAgent();
    const harness = mount({}, { text: "look at  please" });
    h.editor.selection = { start: 8, end: 8 };
    const sink = h.fileDrop as { onDirectoryPaths: (paths: string[]) => void };

    act(() => sink.onDirectoryPaths(["/repo/src", "/repo/docs"]));

    expect(harness.text.getSnapshot()).toBe("look at /repo/src\n/repo/docs\n please");
    expect(h.editor.selection).toEqual({ start: 29, end: 29 });
    expect(h.editor.focus).toHaveBeenCalledTimes(1);
  });

  describe("a passage quoted from the transcript", () => {
    const PASSAGE = { text: "Use **the cache** here.", preview: "Use the cache here." };
    const QUOTE = {
      type: "text" as const,
      mimeType: "text/plain" as const,
      title: "Use the cache here.",
      text: "<quoted-text>\nUse **the cache** here.\n</quoted-text>",
    };
    let transcript: ChatQuoteTarget | null = null;
    function Transcript() {
      transcript = useChatQuoteTarget();
      return null;
    }
    function mountInChat(props: Parameters<typeof mount>[0] = {}) {
      return mount(props, {
        text: "About this:",
        wrap: (composer) => (
          <ChatQuoteProvider>
            <Transcript />
            {composer}
          </ChatQuoteProvider>
        ),
      });
    }

    it("is attached to this conversation alone, leaves the draft as it is and takes the focus", () => {
      seedAgent();
      const harness = mountInChat({
        attachmentScopeKeys: ["workspace-scope"],
        quoteScopeKey: "own-scope",
      });

      act(() => transcript?.quote(PASSAGE));

      expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope).toEqual({
        "own-scope": [{ kind: "quote", scopeKey: "own-scope", attachment: QUOTE }],
      });
      expect(screen.getByTestId("composer-quote-attachment-pill").textContent).toBe(
        "Use the cache here.Quote",
      );
      expect(harness.text.getSnapshot()).toBe("About this:");
      expect(h.editor.focus).toHaveBeenCalledTimes(1);
    });

    it("is one quote however many times it is quoted, and another passage is another", () => {
      seedAgent();
      mountInChat({ quoteScopeKey: "own-scope" });

      act(() => transcript?.quote(PASSAGE));
      act(() => transcript?.quote(PASSAGE));
      act(() => transcript?.quote({ text: "It is warm.", preview: "It is warm." }));

      expect(
        screen.getAllByTestId("composer-quote-attachment-pill").map((pill) => pill.textContent),
      ).toEqual(["Use the cache here.Quote", "It is warm.Quote"]);
    });

    it("goes out with the message as tagged text and is gone once sent", async () => {
      seedAgent();
      const harness = mountInChat({ quoteScopeKey: "own-scope" });
      act(() => transcript?.quote(PASSAGE));

      await submit(harness, "why here?");

      const [, sentText, options] = clientMock().sendAgentMessage.mock.calls[0];
      expect(sentText).toBe("why here?");
      expect(options.attachments).toEqual([QUOTE]);
      expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope).toEqual({});
      expect(screen.queryByTestId("composer-quote-attachment-pill")).toBeNull();
    });

    it("leaves the same passage waiting in another conversation when this one sends it", async () => {
      seedAgent();
      const elsewhere = { kind: "quote" as const, scopeKey: "other-scope", attachment: QUOTE };
      useWorkspaceAttachmentsStore
        .getState()
        .addWorkspaceAttachment({ scopeKey: "other-scope", attachment: elsewhere });
      const harness = mountInChat({ quoteScopeKey: "own-scope" });
      act(() => transcript?.quote(PASSAGE));

      await submit(harness, "why here?");

      expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope).toEqual({
        "other-scope": [elsewhere],
      });
    });

    it("comes back to this conversation, and shared context to the workspace, when a queued message is edited", async () => {
      seedAgent(runTurn());
      const comment = {
        kind: "forge.change_request_comment" as const,
        id: "comment-1",
        title: "Review comment",
        text: "please rename this",
      };
      useWorkspaceAttachmentsStore
        .getState()
        .addWorkspaceAttachment({ scopeKey: "workspace-scope", attachment: comment });
      const harness = mountInChat({
        attachmentScopeKeys: ["workspace-scope"],
        quoteScopeKey: "own-scope",
      });
      act(() => transcript?.quote(PASSAGE));
      await submit(harness, "about both");
      expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope).toEqual({});

      fireEvent.click(screen.getByRole("button", { name: "Edit queued message" }));

      expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope).toEqual({
        "workspace-scope": [comment],
        "own-scope": [{ kind: "quote", scopeKey: "own-scope", attachment: QUOTE }],
      });
    });

    it("is dropped when its pill is removed", () => {
      seedAgent();
      mountInChat({ quoteScopeKey: "own-scope" });
      act(() => transcript?.quote(PASSAGE));

      fireEvent.click(screen.getByRole("button", { name: "Remove quote attachment" }));

      expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope).toEqual({});
      expect(screen.queryByTestId("composer-quote-attachment-pill")).toBeNull();
    });

    it("names its pill for the passage it holds, since pressing it opens nothing", () => {
      seedAgent();
      mountInChat({ quoteScopeKey: "own-scope" });
      act(() => transcript?.quote(PASSAGE));

      expect(screen.getByRole("button", { name: "Quote: Use the cache here." })).toBeTruthy();
    });

    it("has nowhere to go in a composer that was given no scope for quotes", () => {
      seedAgent();
      mountInChat({ attachmentScopeKeys: ["workspace-scope"] });

      expect(transcript?.canQuote()).toBe(false);
    });
  });
});

function ownership(commands: { name: string; source?: string }[] = []) {
  clientMock().getLastServerInfoMessage.mockReturnValue({
    features: { agentCommandOwnership: true },
  });
  clientMock().listCommands.mockResolvedValue({
    commands: commands.map((command) => ({ description: "", argumentHint: "", ...command })),
    ownershipApplicable: true,
    ownershipComplete: true,
    error: null,
  });
}

describe("Composer client slash commands", () => {
  it("runs a client command instead of sending it, then clears the composer", async () => {
    seedAgent();
    const onClientSlashCommand = vi.fn(async () => undefined);
    const harness = mount({ onClientSlashCommand, blurOnSubmit: true });

    await submit(harness, "/exit");

    await waitFor(() => expect(harness.clearDraft).toHaveBeenCalledWith("sent"));
    expect(onClientSlashCommand).toHaveBeenCalledWith(expect.objectContaining({ name: "exit" }));
    expect(clientMock().sendAgentMessage).not.toHaveBeenCalled();
    expect(harness.text.getSnapshot()).toBe("");
    expect(h.editor.blur).toHaveBeenCalledTimes(1);
  });

  it("keeps the command in the composer and shows why it failed", async () => {
    seedAgent();
    const onClientSlashCommand = vi.fn(async () => {
      throw new Error("could not archive");
    });
    const harness = mount({ onClientSlashCommand });

    await submit(harness, "/clear");

    expect((await screen.findAllByRole("alert"))[0].textContent).toBe("could not archive");
    expect(harness.text.getSnapshot()).toBe("/clear");
    expect(harness.clearDraft).not.toHaveBeenCalled();
  });

  it("sends the text to the agent when the provider owns the command name", async () => {
    seedAgent();
    ownership([{ name: "exit", source: "extension" }]);
    const onClientSlashCommand = vi.fn(async () => undefined);
    const harness = mount({ onClientSlashCommand, blurOnSubmit: true });

    await submit(harness, "/exit");

    await waitFor(() => expect(clientMock().sendAgentMessage).toHaveBeenCalledTimes(1));
    expect(clientMock().sendAgentMessage.mock.calls[0][1]).toBe("/exit");
    expect(onClientSlashCommand).not.toHaveBeenCalled();
    expect(h.editor.blur).toHaveBeenCalledTimes(1);
  });

  it("takes no action when a builtin and an extension both claim the command", async () => {
    seedAgent();
    ownership([
      { name: "exit", source: "builtin" },
      { name: "exit", source: "extension" },
    ]);
    const onClientSlashCommand = vi.fn(async () => undefined);
    const harness = mount({ onClientSlashCommand });

    await submit(harness, "/exit");

    expect((await screen.findAllByRole("alert"))[0].textContent).toBe(
      "Command ownership is ambiguous; no action was taken.",
    );
    expect(onClientSlashCommand).not.toHaveBeenCalled();
    expect(clientMock().sendAgentMessage).not.toHaveBeenCalled();
    expect(harness.text.getSnapshot()).toBe("/exit");
  });

  it("refuses to guess when the host has not said what it supports", async () => {
    seedAgent();
    clientMock().getLastServerInfoMessage.mockReturnValue(null);
    const onClientSlashCommand = vi.fn(async () => undefined);
    const harness = mount({ onClientSlashCommand });

    await submit(harness, "/exit");

    expect((await screen.findAllByRole("alert"))[0].textContent).toBe(
      "Cannot verify command ownership; try again.",
    );
    expect(onClientSlashCommand).not.toHaveBeenCalled();
  });

  it("refuses to guess while the host that tracks ownership is disconnected", async () => {
    seedAgent();
    ownership();
    h.isConnected = false;
    const onClientSlashCommand = vi.fn(async () => undefined);
    const harness = mount({ onClientSlashCommand });

    await submit(harness, "/exit");

    expect((await screen.findAllByRole("alert"))[0].textContent).toBe(
      "Cannot verify command ownership; try again.",
    );
    expect(clientMock().listCommands).not.toHaveBeenCalled();
  });

  it("explains when the session's own command catalog cannot be read", async () => {
    seedAgent();
    ownership();
    clientMock().listCommands.mockResolvedValue({
      commands: [],
      ownershipApplicable: true,
      ownershipComplete: false,
      error: "Command catalog is unavailable",
    });
    const onClientSlashCommand = vi.fn(async () => undefined);
    const harness = mount({ onClientSlashCommand });

    await submit(harness, "/exit");

    const alert = (await screen.findAllByRole("alert"))[0];
    expect(alert.textContent).not.toBe("Cannot verify command ownership; try again.");
    expect(alert.textContent?.length).toBeGreaterThan(0);
    expect(onClientSlashCommand).not.toHaveBeenCalled();
  });

  it("drops the check when the draft changes before the catalog arrives", async () => {
    seedAgent();
    ownership();
    let deliver: (value: unknown) => void = () => undefined;
    clientMock().listCommands.mockImplementation(
      () =>
        new Promise((resolve) => {
          deliver = resolve;
        }),
    );
    const onClientSlashCommand = vi.fn(async () => undefined);
    const harness = mount({ onClientSlashCommand });

    await submit(harness, "/exit");
    type(harness, "/exit and more");
    await act(async () =>
      deliver({ commands: [], ownershipApplicable: true, ownershipComplete: true, error: null }),
    );

    expect(onClientSlashCommand).not.toHaveBeenCalled();
    expect(clientMock().sendAgentMessage).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("also drops the check when the command catalog was revised meanwhile", async () => {
    seedAgent();
    ownership();
    let deliver: (value: unknown) => void = () => undefined;
    clientMock().listCommands.mockImplementation(
      () =>
        new Promise((resolve) => {
          deliver = resolve;
        }),
    );
    const onClientSlashCommand = vi.fn(async () => undefined);
    const harness = mount({ onClientSlashCommand });

    await submit(harness, "/exit");
    harness.queryClient.setQueryData(agentCommandRevisionKey(SERVER, AGENT), 5);
    await act(async () =>
      deliver({ commands: [], ownershipApplicable: true, ownershipComplete: true, error: null }),
    );

    expect(onClientSlashCommand).not.toHaveBeenCalled();
  });

  it("runs the command when the agent is running and the user queues it", async () => {
    seedAgent(runTurn());
    const onClientSlashCommand = vi.fn(async () => undefined);
    const harness = mount({ onClientSlashCommand });
    type(harness, "/exit");

    await act(async () => {
      harness.input().onQueue?.({ text: "/exit", attachments: [], cwd: "/repo" });
    });

    await waitFor(() => expect(onClientSlashCommand).toHaveBeenCalledTimes(1));
    expect(queued()).toEqual([]);
  });

  it("queues the text when the provider owns the command name", async () => {
    seedAgent(runTurn());
    ownership([{ name: "exit", source: "extension" }]);
    const onClientSlashCommand = vi.fn(async () => undefined);
    const harness = mount({ onClientSlashCommand });
    type(harness, "/exit");

    await act(async () => {
      harness.input().onQueue?.({ text: "/exit", attachments: [], cwd: "/repo" });
    });

    await waitFor(() => expect(queued().map((item) => item.text)).toEqual(["/exit"]));
    expect(onClientSlashCommand).not.toHaveBeenCalled();
  });

  it("does not queue a command whose ownership is ambiguous", async () => {
    seedAgent(runTurn());
    ownership([
      { name: "exit", source: "builtin" },
      { name: "exit", source: "extension" },
    ]);
    const harness = mount({ onClientSlashCommand: vi.fn(async () => undefined) });
    type(harness, "/exit");

    await act(async () => {
      harness.input().onQueue?.({ text: "/exit", attachments: [], cwd: "/repo" });
    });

    expect((await screen.findAllByRole("alert"))[0].textContent).toBe(
      "Command ownership is ambiguous; no action was taken.",
    );
    expect(queued()).toEqual([]);
  });

  it("reports an ownership check the host answered with an error", async () => {
    seedAgent();
    ownership();
    clientMock().listCommands.mockResolvedValue({
      commands: [],
      ownershipApplicable: true,
      ownershipComplete: true,
      error: "catalog exploded",
    });
    const onClientSlashCommand = vi.fn(async () => undefined);
    const harness = mount({ onClientSlashCommand });

    await submit(harness, "/exit");

    expect((await screen.findAllByRole("alert"))[0].textContent).toBe(
      "Cannot verify command ownership; try again.",
    );
    expect(onClientSlashCommand).not.toHaveBeenCalled();
  });

  it("sends a client command name as plain text when the host does not handle client commands", async () => {
    seedAgent();
    const harness = mount();

    await submit(harness, "/exit");

    await waitFor(() => expect(clientMock().sendAgentMessage).toHaveBeenCalledTimes(1));
    expect(clientMock().sendAgentMessage.mock.calls[0][1]).toBe("/exit");
  });
});

interface AutocompleteInput {
  userInput: string;
  cursorIndex: number;
  serverId: string;
  agentId: string;
  canExecuteClientSlashCommand: boolean;
  setUserInput: (text: string) => void;
  onAutocompleteApplied: () => void;
  onClientSlashCommand: (command: { kind: string; execution: string }, name: string) => void;
}

function autocomplete(): AutocompleteInput {
  return h.autocompleteInput as AutocompleteInput;
}

describe("Composer autocomplete", () => {
  const exitCommand = {
    name: "exit",
    aliases: ["quit", "q"],
    description: "",
    descriptionKey: "composer.clientCommands.archiveAgent" as const,
    argumentHint: "",
    kind: "archive-agent" as const,
    execution: "immediate" as const,
  };

  it("follows the draft text and caret, and writes accepted suggestions back", async () => {
    vi.useFakeTimers();
    try {
      seedAgent();
      const harness = mount({}, { text: "/he" });
      expect(autocomplete()).toMatchObject({
        userInput: "/he",
        cursorIndex: 0,
        serverId: SERVER,
        agentId: AGENT,
        canExecuteClientSlashCommand: true,
      });

      act(() => harness.input().onSelectionChange?.({ start: 99, end: 99 }));
      await act(async () => {
        await vi.runAllTimersAsync(); // virtual time
      });
      expect(autocomplete().cursorIndex).toBe(3);

      act(() => autocomplete().setUserInput("/help "));
      expect(harness.text.getSnapshot()).toBe("/help ");
      act(() => autocomplete().onAutocompleteApplied());
      expect(h.editor.focus).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers suggestions, applies the chosen one against the live editor and routes keys to the list", () => {
    seedAgent();
    const onSelectOption = vi.fn();
    const onKeyPress = vi.fn(() => true);
    h.autocompleteResult = {
      ...(h.autocompleteResult as object),
      isVisible: true,
      options: [{ id: "help", label: "/help" }],
      onSelectOption,
      onKeyPress,
    };
    const harness = mount({}, { text: "/he" });
    h.editor.selection = { start: 3, end: 3 };

    fireEvent.click(screen.getByTestId("autocomplete-help"));
    expect(onSelectOption).toHaveBeenCalledWith(
      { id: "help", label: "/help" },
      { text: "/he", selection: { start: 3, end: 3 } },
    );

    const event = {
      key: "ArrowDown",
      shiftKey: false,
      preventDefault: vi.fn(),
      input: { text: "/he", selection: { start: 3, end: 3 } },
    };
    expect(harness.input().onKeyPress?.(event)).toBe(true);
    expect(onKeyPress).toHaveBeenCalledWith(event);
  });

  it("keeps suggestions and their keys out of a terminal prompt", () => {
    const onKeyPress = vi.fn(() => true);
    h.autocompleteResult = {
      ...(h.autocompleteResult as object),
      isVisible: true,
      options: [{ id: "help", label: "/help" }],
      onKeyPress,
    };
    const harness = mount({ inputMode: "terminal" }, { text: "/he" });

    expect(screen.queryByTestId("autocomplete")).toBeNull();
    expect(
      harness.input().onKeyPress?.({
        key: "ArrowDown",
        shiftKey: false,
        preventDefault: vi.fn(),
        input: { text: "/he", selection: { start: 3, end: 3 } },
      }),
    ).toBe(false);
    expect(onKeyPress).not.toHaveBeenCalled();
  });

  it("will not run a client command from the list while attachments would be dropped", () => {
    seedAgent();
    mount({ attachments: [{ kind: "image", metadata: image("pic") }] });

    expect(autocomplete().canExecuteClientSlashCommand).toBe(false);
  });

  it("runs a client command picked from the list once ownership is confirmed", async () => {
    seedAgent();
    const onClientSlashCommand = vi.fn(async () => undefined);
    mount({ onClientSlashCommand });

    await act(async () => autocomplete().onClientSlashCommand(exitCommand, "quit"));

    await waitFor(() => expect(onClientSlashCommand).toHaveBeenCalledTimes(1));
    expect(onClientSlashCommand).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "archive-agent" }),
    );
  });

  it("does nothing with a picked client command when the host handles none", async () => {
    seedAgent();
    const harness = mount({}, { text: "/qu" });

    await act(async () => autocomplete().onClientSlashCommand(exitCommand, "quit"));

    await waitFor(() => expect(clientMock().getLastServerInfoMessage).toHaveBeenCalled());
    expect(clientMock().sendAgentMessage).not.toHaveBeenCalled();
    expect(harness.text.getSnapshot()).toBe("/qu");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not run a picked command the provider turned out to own, or an ambiguous one", async () => {
    seedAgent();
    ownership([{ name: "quit", source: "extension" }]);
    const onClientSlashCommand = vi.fn(async () => undefined);
    mount({ onClientSlashCommand });

    await act(async () => autocomplete().onClientSlashCommand(exitCommand, "quit"));
    expect((await screen.findAllByRole("alert"))[0].textContent).toBe(
      "Cannot verify command ownership; try again.",
    );

    ownership([
      { name: "quit", source: "builtin" },
      { name: "quit", source: "extension" },
    ]);
    await act(async () => autocomplete().onClientSlashCommand(exitCommand, "quit"));
    await waitFor(() =>
      expect(screen.getAllByRole("alert")[0].textContent).toBe(
        "Command ownership is ambiguous; no action was taken.",
      ),
    );
    expect(onClientSlashCommand).not.toHaveBeenCalled();
  });
});

describe("Composer side questions", () => {
  it("opens the side panel with the question instead of sending it to the agent", async () => {
    seedAgent();
    const harness = mount();
    expect(screen.getByTestId("btw-panel").getAttribute("data-opened")).toBe("false");

    await submit(harness, "/btw why is this slow?");

    await waitFor(() =>
      expect(screen.getByTestId("btw-panel").getAttribute("data-question")).toBe(
        "why is this slow?",
      ),
    );
    expect(screen.getByTestId("btw-panel").getAttribute("data-opened")).toBe("true");
    expect(clientMock().sendAgentMessage).not.toHaveBeenCalled();
    expect(harness.text.getSnapshot()).toBe("");
    expect(harness.clearDraft).toHaveBeenCalledWith("sent");

    fireEvent.click(screen.getByTestId("btw-consume"));
    expect(screen.getByTestId("btw-panel").getAttribute("data-question")).toBe("");
    fireEvent.click(screen.getByTestId("btw-close"));
    expect(screen.getByTestId("btw-panel").getAttribute("data-opened")).toBe("false");
  });

  it("asks the user to remove attachments, which side questions cannot carry", async () => {
    seedAgent();
    const harness = mount({ attachments: [{ kind: "image", metadata: image("pic") }] });

    await submit(harness, "/btw what is in this picture?");

    expect((await screen.findAllByRole("alert"))[0].textContent).toBe(
      "Side questions support text only. Remove the attachments to send this question.",
    );
    expect(harness.text.getSnapshot()).toBe("/btw what is in this picture?");
    expect(screen.getByTestId("btw-panel").getAttribute("data-opened")).toBe("false");
  });

  it("requires an existing conversation", async () => {
    const harness = mount({ onSubmitMessage: vi.fn(async () => undefined) });
    expect(screen.queryByTestId("btw-panel")).toBeNull();

    await submit(harness, "/btw hello?");

    expect((await screen.findAllByRole("alert"))[0].textContent).toBe(
      "Start a conversation before asking a side question.",
    );
  });

  it("opens AGY side questions when native command ownership is not applicable", async () => {
    seedAgent({ provider: "antigravity", model: "gemini-pro-orchestrator-neon" });
    clientMock().getLastServerInfoMessage.mockReturnValue({
      features: { agentCommandOwnership: true },
    });
    clientMock().listCommands.mockResolvedValue({
      commands: [],
      ownershipApplicable: false,
      ownershipComplete: false,
      error: null,
    });
    const harness = mount();
    await submit(harness, "/btw 检查进度");
    await waitFor(() =>
      expect(screen.getByTestId("btw-panel").getAttribute("data-question")).toBe("检查进度"),
    );
    expect(screen.getByTestId("btw-panel").getAttribute("data-opened")).toBe("true");
    expect(clientMock().listCommands).toHaveBeenCalledTimes(1);
    expect(clientMock().sendAgentMessage).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("forwards /btw to a provider that implements it natively", async () => {
    seedAgent();
    ownership([{ name: "btw", source: "extension" }]);
    const harness = mount({ blurOnSubmit: true });

    await submit(harness, "/btw native question");

    await waitFor(() => expect(clientMock().sendAgentMessage).toHaveBeenCalledTimes(1));
    expect(clientMock().sendAgentMessage.mock.calls[0][1]).toBe("/btw native question");
    expect(screen.getByTestId("btw-panel").getAttribute("data-opened")).toBe("false");
    expect(h.editor.blur).toHaveBeenCalledTimes(1);
  });

  it("takes no action when it cannot tell who owns /btw", async () => {
    seedAgent();
    ownership([
      { name: "btw", source: "builtin" },
      { name: "btw", source: "extension" },
    ]);
    const harness = mount();

    await submit(harness, "/btw who answers?");

    expect((await screen.findAllByRole("alert"))[0].textContent).toBe(
      "Command ownership is ambiguous; no action was taken.",
    );
    expect(clientMock().sendAgentMessage).not.toHaveBeenCalled();
  });

  it("routes a queued /btw the same way: side panel, native queue, or no action", async () => {
    seedAgent(runTurn());
    const harness = mount();
    type(harness, "/btw quick one");
    await act(async () => {
      harness.input().onQueue?.({ text: "/btw quick one", attachments: [], cwd: "/repo" });
    });
    await waitFor(() =>
      expect(screen.getByTestId("btw-panel").getAttribute("data-question")).toBe("quick one"),
    );
    expect(queued()).toEqual([]);

    ownership([{ name: "btw", source: "extension" }]);
    type(harness, "/btw native one");
    await act(async () => {
      harness.input().onQueue?.({ text: "/btw native one", attachments: [], cwd: "/repo" });
    });
    await waitFor(() => expect(queued().map((item) => item.text)).toEqual(["/btw native one"]));

    ownership([
      { name: "btw", source: "builtin" },
      { name: "btw", source: "extension" },
    ]);
    type(harness, "/btw unclear one");
    await act(async () => {
      harness.input().onQueue?.({ text: "/btw unclear one", attachments: [], cwd: "/repo" });
    });
    expect((await screen.findAllByRole("alert"))[0].textContent).toBe(
      "Command ownership is ambiguous; no action was taken.",
    );
    expect(queued()).toHaveLength(1);
  });

  it("treats /btw as ordinary text in a terminal prompt", async () => {
    const onSubmitMessage = vi.fn(async () => undefined);
    const harness = mount({ inputMode: "terminal", onSubmitMessage });

    await submit(harness, "/btw --help");

    await waitFor(() => expect(onSubmitMessage).toHaveBeenCalledTimes(1));
    expect(onSubmitMessage).toHaveBeenCalledWith(expect.objectContaining({ text: "/btw --help" }));
  });
});

interface VoiceMock {
  isVoiceSwitching: boolean;
  isVoiceModeForAgent: ReturnType<typeof vi.fn>;
  startVoice: ReturnType<typeof vi.fn>;
}

function useVoice(overrides: Partial<VoiceMock> = {}): VoiceMock {
  const voice: VoiceMock = {
    isVoiceSwitching: false,
    isVoiceModeForAgent: vi.fn(() => false),
    startVoice: vi.fn(async () => undefined),
    ...overrides,
  };
  h.voice = voice;
  return voice;
}

describe("Composer voice mode", () => {
  it("starts voice mode for an agent that supports it", async () => {
    h.shortcuts = { "voice-toggle": [["Mod", "Shift", "V"]] };
    const voice = useVoice();
    seedAgent({ capabilities: { supportsRealtimeVoice: true } } as Partial<Agent>);
    mount();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Enable Voice mode" }));
    });

    expect(voice.startVoice).toHaveBeenCalledWith(SERVER, AGENT);
  });

  it("starts voice from the editor's own voice action and reports a failure", async () => {
    const voice = useVoice({
      startVoice: vi.fn(async () => {
        throw new Error("microphone blocked");
      }),
    });
    seedAgent({ capabilities: { supportsRealtimeVoice: true } } as Partial<Agent>);
    const harness = mount();

    await act(async () => harness.input().onStartRealtimeVoice?.());

    expect(voice.startVoice).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith("microphone blocked"));
  });

  it("offers no voice button when the agent cannot do voice, is running, or voice is already on", () => {
    const voice = useVoice();
    seedAgent();
    mount();
    expect(screen.queryByRole("button", { name: "Enable Voice mode" })).toBeNull();

    seedAgent({ capabilities: { supportsRealtimeVoice: true }, ...runTurn() } as Partial<Agent>);
    expect(screen.queryByRole("button", { name: "Enable Voice mode" })).toBeNull();

    voice.isVoiceModeForAgent.mockReturnValue(true);
    seedAgent({ capabilities: { supportsRealtimeVoice: true } } as Partial<Agent>);
    expect(screen.queryByRole("button", { name: "Enable Voice mode" })).toBeNull();
  });

  it("makes room for the send button on a compact screen once there is something to send", () => {
    h.compact = true;
    useVoice();
    seedAgent({ capabilities: { supportsRealtimeVoice: true } } as Partial<Agent>);
    const harness = mount();
    expect(screen.getByRole("button", { name: "Enable Voice mode" })).toBeTruthy();

    type(harness, "hello");

    expect(screen.queryByRole("button", { name: "Enable Voice mode" })).toBeNull();
  });

  it("disables the voice button while voice is switching or the host is offline", () => {
    useVoice({ isVoiceSwitching: true });
    seedAgent({ capabilities: { supportsRealtimeVoice: true } } as Partial<Agent>);
    mount();

    expect(
      screen.getByRole("button", { name: "Enable Voice mode" }).getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("creates the draft's agent first when voice starts from an empty draft", async () => {
    const voice = useVoice();
    const onCreateVoiceAgent = vi.fn(async () => "fresh-agent");
    const harness = mount({
      onCreateVoiceAgent,
      onSubmitMessage: vi.fn(async () => undefined),
      agentControls: {
        selectedProvider: "claude",
        providerDefinitions: [{ id: "claude", supportsRealtimeVoice: true }],
      } as never,
    });
    expect(screen.getByTestId("draft-agent-controls").getAttribute("data-provider")).toBe("claude");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Enable Voice mode" }));
    });

    expect(onCreateVoiceAgent).toHaveBeenCalledTimes(1);
    expect(voice.startVoice).toHaveBeenCalledWith(SERVER, "fresh-agent");

    type(harness, "typed something");
    expect(screen.queryByRole("button", { name: "Enable Voice mode" })).toBeNull();
  });
});

describe("Composer surface", () => {
  it("shows the agent's context usage, and a pending meter while a new agent starts", () => {
    seedAgent({
      lastUsage: {
        contextWindowMaxTokens: 200_000,
        contextWindowUsedTokens: 50_000,
        totalCostUsd: 1.5,
      },
    } as Partial<Agent>);
    mount();
    const meter = screen.getByTestId("context-meter");
    expect(meter.getAttribute("data-max")).toBe("200000");
    expect(meter.getAttribute("data-used")).toBe("50000");
    expect(meter.getAttribute("data-cost")).toBe("1.5");

    seedAgent({ status: "initializing" } as Partial<Agent>);
    const pending = screen.getByTestId("context-meter");
    expect(pending.getAttribute("data-max")).toBe("null");
    expect(pending.getAttribute("data-used")).toBe("null");

    seedAgent();
    expect(screen.queryByTestId("context-meter")).toBeNull();
  });

  it("keeps token statistics reachable without a context window", () => {
    seedAgent({ lastUsage: { inputTokens: 30, cachedInputTokens: 0 } });
    mount();
    expect(screen.getByTestId("context-meter").getAttribute("data-max")).toBe("null");
  });

  it("shows no usage meter before there is an agent", () => {
    mount({ onSubmitMessage: vi.fn(async () => undefined) });

    expect(screen.queryByTestId("context-meter")).toBeNull();
    expect(screen.getByTestId("slot-before-voice").childElementCount).toBe(0);
  });

  it("uses the live agent controls for an agent and returns focus when their menu closes", () => {
    seedAgent();
    mount();

    fireEvent.click(screen.getByTestId("agent-controls"));

    expect(screen.getByTestId("agent-controls").getAttribute("data-agent")).toBe(AGENT);
    expect(h.editor.focus).toHaveBeenCalledTimes(1);
  });

  it("drops the chat affordances for a terminal prompt", () => {
    seedAgent({ capabilities: { supportsRealtimeVoice: true } } as Partial<Agent>);
    useVoice();
    const harness = mount({ inputMode: "terminal" });

    expect(screen.queryByTestId("agent-controls")).toBeNull();
    expect(screen.queryByTestId("command-hint")).toBeNull();
    expect(screen.queryByTestId("btw-panel")).toBeNull();
    expect(screen.queryByRole("button", { name: "Enable Voice mode" })).toBeNull();
    expect(harness.input().placeholder).toBe("Prompt");
    expect(harness.input().inputMode).toBe("terminal");
  });

  it("picks the placeholder for the layout unless the caller supplies one", () => {
    seedAgent();
    const harness = mount();
    expect(harness.input().placeholder).toBe(
      "Message the agent, tag @files, or use /commands and /skills",
    );
    // Without a suggestion there is no key to name.
    expect(harness.input().placeholderSuffix).toBeNull();

    harness.rerender({ isCompactLayout: true });
    expect(harness.input().placeholder).toBe("Message, @files, /commands");
    expect(screen.getByTestId("agent-controls").getAttribute("data-compact")).toBe("true");

    harness.rerender({ placeholder: "Prompt Codex" });
    expect(harness.input().placeholder).toBe("Prompt Codex");
  });

  it("shows the predicted prompt as ghost text and fills the empty draft with it on Tab", () => {
    const suggestion = "run the tests\nthen commit";
    seedAgent({
      runtimeInfo: {
        provider: "claude",
        sessionId: "native-1",
        extra: { promptSuggestion: suggestion },
      },
    } as Partial<Agent>);
    const harness = mount();
    const press = (key: string, shiftKey = false) => {
      const preventDefault = vi.fn();
      let handled = false;
      act(() => {
        handled =
          harness.input().onKeyPress?.({
            key,
            shiftKey,
            preventDefault,
            input: { text: h.editor.text, selection: h.editor.selection },
          }) ?? false;
      });
      return { handled, prevented: preventDefault.mock.calls.length > 0 };
    };

    expect(harness.input().placeholder).toBe("run the tests…");
    expect(screen.queryByTestId("composer-prompt-suggestion-hint")).toBeNull();
    // The input shows the keycap after the ghost text while its draft is empty.
    expect(screen.getByTestId("composer-prompt-suggestion-keycap").textContent).toBe("Tab");
    // Shift+Tab still moves focus, and other keys type.
    expect(press("Tab", true)).toEqual({ handled: false, prevented: false });
    expect(press("a")).toEqual({ handled: false, prevented: false });
    expect(harness.text.getSnapshot()).toBe("");

    expect(press("Tab")).toEqual({ handled: true, prevented: true });
    expect(harness.text.getSnapshot()).toBe(suggestion);
    expect(h.editor.selection).toEqual({ start: suggestion.length, end: suggestion.length });
    expect(screen.queryByTestId("composer-prompt-suggestion-hint")).toBeNull();
    // With text in the draft Tab is an ordinary key again.
    expect(press("Tab")).toEqual({ handled: false, prevented: false });
    expect(clientMock().sendAgentMessage).not.toHaveBeenCalled();
  });

  it("fills the draft when the suggestion hint is pressed and lets autocomplete take Tab first", () => {
    seedAgent({
      runtimeInfo: {
        provider: "claude",
        sessionId: "native-1",
        extra: { promptSuggestion: "commit it" },
      },
    } as Partial<Agent>);
    const harness = mount({ isCompactLayout: true });
    expect(screen.getByTestId("composer-prompt-suggestion-hint").textContent).toBe(
      "Use suggestion",
    );
    expect(harness.input().placeholderSuffix).toBeNull();

    (h.autocompleteResult as { onKeyPress: ReturnType<typeof vi.fn> }).onKeyPress = vi.fn(
      () => true,
    );
    harness.rerender();
    let handled = false;
    act(() => {
      handled =
        harness.input().onKeyPress?.({
          key: "Tab",
          shiftKey: false,
          preventDefault: vi.fn(),
          input: { text: "", selection: { start: 0, end: 0 } },
        }) ?? false;
    });
    expect(handled).toBe(true);
    expect(harness.text.getSnapshot()).toBe("");

    fireEvent.click(screen.getByTestId("composer-prompt-suggestion-hint"));
    expect(harness.text.getSnapshot()).toBe("commit it");
  });

  it("shows no predicted prompt while the agent runs or in a read-only composer", () => {
    const suggested = {
      runtimeInfo: {
        provider: "claude",
        sessionId: "native-1",
        extra: { promptSuggestion: "commit it" },
      },
    } as Partial<Agent>;
    seedAgent({ ...suggested, ...runTurn() });
    const harness = mount();
    expect(harness.input().placeholder).toBe(
      "Message the agent, tag @files, or use /commands and /skills",
    );
    expect(screen.queryByTestId("composer-prompt-suggestion-hint")).toBeNull();
    expect(harness.input().placeholderSuffix).toBeNull();
    harness.unmount();

    seedAgent(suggested);
    const readOnly = mount({ readOnly: true });
    expect(readOnly.input().placeholder).not.toBe("commit it");
    expect(screen.queryByTestId("composer-prompt-suggestion-hint")).toBeNull();
    expect(readOnly.input().placeholderSuffix).toBeNull();
  });

  it("shows read-only content without command hints or side questions", () => {
    seedAgent();
    mount({ readOnly: true }, { text: "/help " });

    expect(screen.queryByTestId("command-hint")).toBeNull();
    expect(screen.queryByTestId("btw-panel")).toBeNull();
    expect((h.inputProps as MessageInputProps).readOnly).toBe(true);
  });

  it("passes the draft's command context to the argument hint", () => {
    seedAgent();
    const draftConfig = { provider: "claude", cwd: "/repo" };
    const harness = mount({ commandDraftConfig: draftConfig as never });

    expect(h.commandHintProps).toMatchObject({
      text: harness.text,
      serverId: SERVER,
      agentId: AGENT,
      draftConfig,
    });
  });

  it("hides the queue, errors and side panel while the editor is fullscreen", async () => {
    seedAgent(runTurn());
    const editingSession = new ComposerEditingSession();
    const harness = mount({ editingSession });
    await submit(harness, "queued while running");
    expect(screen.getByText("queued while running")).toBeTruthy();

    act(() => editingSession.setFullscreen(true));

    expect(screen.queryByText("queued while running")).toBeNull();
    expect(screen.queryByTestId("btw-panel")).toBeNull();
    expect(harness.input().editingSession).toBe(editingSession);

    act(() => editingSession.setFullscreen(false));
    expect(screen.getByText("queued while running")).toBeTruthy();
  });

  it("autofocuses only on a desktop-sized screen and lets the parent request focus", () => {
    seedAgent();
    const onFocusInput = vi.fn();
    const harness = mount({ autoFocus: true, autoFocusKey: "tab-2", onFocusInput });
    expect(harness.input().autoFocus).toBe(true);
    expect(harness.input().autoFocusKey).toBe(`${SERVER}:${AGENT}:tab-2`);

    const focus = onFocusInput.mock.calls[0][0] as () => void;
    focus();
    expect(h.editor.focus).toHaveBeenCalledTimes(1);

    h.compact = true;
    harness.rerender({ autoFocusKey: "tab-3" });
    expect(harness.input().autoFocus).toBe(false);
  });

  it("inserts a feature command in front of the draft and focuses the editor", () => {
    seedAgent();
    const harness = mount({}, { text: "the failing test" });
    const context = h.featureCommands as {
      serverId: string;
      agentId: string;
      setUserInput: (text: string) => void;
    };
    expect(context).toMatchObject({ serverId: SERVER, agentId: AGENT });

    act(() => context.setUserInput("/review "));

    expect(harness.text.getSnapshot()).toBe("/review the failing test");
    expect(h.editor.focus).toHaveBeenCalledTimes(1);
  });

  it("waits for pasted forge links to resolve before allowing submit when asked to", () => {
    h.forgeResolving = true;
    h.remoteUrl = "git@github.com:acme/app.git";
    seedAgent();
    const onDetected = vi.fn();
    const harness = mount({
      waitForForgeAutoAttachOnSubmit: true,
      onForgeChangeRequestDetected: onDetected,
    });

    expect(harness.input().isSubmitDisabled).toBe(true);
    expect(harness.input().isSubmitLoading).toBe(false);
    expect(h.forgeBindingInput).toMatchObject({
      remoteUrl: "git@github.com:acme/app.git",
      cwd: "/repo",
      serverId: SERVER,
      text: "",
      onChangeRequestDetected: onDetected,
    });

    harness.rerender({ waitForForgeAutoAttachOnSubmit: false });
    expect(harness.input().isSubmitDisabled).toBe(false);
  });

  it("reports the composer's height and forwards submit presentation to the editor", () => {
    seedAgent();
    const onComposerHeightChange = vi.fn();
    const harness = mount({
      onComposerHeightChange,
      submitLabel: "Run",
      submitIcon: "return",
      submitButtonTestID: "run-button",
      submitButtonAccessibilityLabel: "Run command",
      allowEmptySubmit: true,
      hasExternalContent: true,
    });

    harness.input().onHeightChange?.(120);

    expect(onComposerHeightChange).toHaveBeenCalledWith(120);
    expect(harness.input()).toMatchObject({
      submitLabel: "Run",
      submitIcon: "return",
      submitButtonTestID: "run-button",
      submitButtonAccessibilityLabel: "Run command",
      allowEmptySubmit: true,
      hasExternalContent: true,
    });
  });

  it("submits an empty message when the host allows it", async () => {
    const onSubmitMessage = vi.fn(async () => undefined);
    const harness = mount({ onSubmitMessage, allowEmptySubmit: true });

    await submit(harness, "");

    await waitFor(() => expect(onSubmitMessage).toHaveBeenCalledTimes(1));
    expect(onSubmitMessage).toHaveBeenCalledWith({ text: "", attachments: [], cwd: "/repo" });
  });
});

describe("Composer on a phone or tablet", () => {
  beforeEach(() => {
    h.native = true;
  });

  it("adds camera and clipboard images to the attachment menu", () => {
    seedAgent();
    const harness = mount();

    expect(harness.input().attachmentMenuItems.map((item) => [item.id, item.label])).toEqual([
      ["image", "Add image"],
      ["camera", "Take photo"],
      ["paste-image", "Paste image"],
      ["github", "Add issue or PR"],
      ["file", "Upload file"],
    ]);
  });

  it("attaches a photo from the camera and reports a camera failure", async () => {
    seedAgent();
    h.takePhoto = vi.fn(async () => [
      { source: { kind: "file_uri", uri: "file:///photo.jpg" }, mimeType: "image/jpeg" },
    ]);
    const harness = mount();

    await act(async () => menuItem(harness, "camera").onSelect());
    await waitFor(() =>
      expect(harness.attachments()).toEqual([{ kind: "image", metadata: image("file-image") }]),
    );

    h.takePhoto = vi.fn(async () => null);
    await act(async () => menuItem(harness, "camera").onSelect());
    expect(harness.attachments()).toHaveLength(1);

    h.takePhoto = vi.fn(async () => {
      throw new Error("camera unavailable");
    });
    await act(async () => menuItem(harness, "camera").onSelect());
    await waitFor(() =>
      expect(h.toastError).toHaveBeenCalledWith("Failed to take or attach photo"),
    );
  });

  it("attaches the clipboard image, and says so when the clipboard holds none", async () => {
    seedAgent();
    const harness = mount();

    await act(async () => menuItem(harness, "paste-image").onSelect());
    await waitFor(() =>
      expect(h.toastError).toHaveBeenCalledWith(
        "No image in the current clipboard. Try pasting from your keyboard.",
      ),
    );

    h.readClipboardImage = vi.fn(async () => ({
      source: { kind: "data_url", dataUrl: "data:image/png;base64,AA" },
      mimeType: "image/png",
    }));
    await act(async () => menuItem(harness, "paste-image").onSelect());
    await waitFor(() =>
      expect(harness.attachments()).toEqual([{ kind: "image", metadata: image("data-image") }]),
    );

    h.readClipboardImage = vi.fn(async () => {
      throw new Error("clipboard locked");
    });
    await act(async () => menuItem(harness, "paste-image").onSelect());
    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith("Failed to paste image"));
  });

  it("follows the caret immediately and focuses the editor directly for a shortcut", () => {
    seedAgent();
    const harness = mount({}, { text: "/he" });

    act(() => harness.input().onSelectionChange?.({ start: 2, end: 2 }));
    expect(autocomplete().cursorIndex).toBe(2);

    expect(keyboard().handle({ id: "message-input.focus" })).toBe(true);
    expect(h.editor.focus).toHaveBeenCalledTimes(1);
    expect(h.focusWithRetries).not.toHaveBeenCalled();
  });

  it("does not raise the keyboard when a menu closes or a feature command is inserted", () => {
    seedAgent();
    const harness = mount({ autoFocus: true }, { text: "draft" });

    fireEvent.click(screen.getByTestId("agent-controls"));
    act(() =>
      (h.featureCommands as { setUserInput: (text: string) => void }).setUserInput("/plan "),
    );

    expect(harness.text.getSnapshot()).toBe("/plan draft");
    expect(h.editor.focus).not.toHaveBeenCalled();
    expect(harness.input().autoFocus).toBe(false);
  });
});
