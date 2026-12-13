/** @vitest-environment jsdom */
import React, { createRef, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { ComposerAttachment } from "@/attachments/types";
import { ComposerEditingSession } from "@/composer/editing-session";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import type { TextReplacement } from "@/composer/types";
import "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { MessageInput, type MessageInputProps, type MessageInputRef } from "./input";

const h = vi.hoisted(() => ({
  compact: false,
  finePointer: true,
  toastError: null as unknown as (message: string) => void,
  voice: null as unknown,
  shortcuts: {} as Record<string, string[][] | null>,
  dictation: null as unknown,
  dictationOptions: null as unknown,
  heightArgs: null as unknown,
  heightResult: null as unknown,
  iosSubmit: null as unknown,
  pasteImages: null as unknown,
  unavailable: null as string | null,
  focusWithRetries: null as unknown as (input: unknown) => () => void,
}));

vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <div data-testid="draft-markdown">{text}</div>,
}));
vi.mock("@/hooks/use-dictation", () => ({
  useDictation: (options: unknown) => {
    h.dictationOptions = options;
    return h.dictation;
  },
}));
vi.mock("@/hooks/use-fine-pointer", () => ({ hasFinePointer: () => h.finePointer }));
vi.mock("@/hooks/use-shortcut-keys", () => ({
  useShortcutKeys: (id: string) => h.shortcuts[id] ?? null,
}));
vi.mock("@/hooks/use-ios-hardware-keyboard-submit", () => ({
  useIosHardwareKeyboardSubmit: (input: unknown) => {
    h.iosSubmit = input;
  },
}));
vi.mock("@/composer/input/use-paste-images-effect", () => ({
  usePasteImagesEffect: (input: unknown) => {
    h.pasteImages = input;
  },
}));
vi.mock("./height", () => ({
  useComposerHeight: (args: unknown) => {
    h.heightArgs = args;
    return h.heightResult;
  },
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: h.toastError }) }));
vi.mock("@/contexts/voice-context", () => ({ useVoiceOptional: () => h.voice }));
vi.mock("@/utils/server-info-capabilities", () => ({
  resolveVoiceUnavailableMessage: () => h.unavailable,
}));
vi.mock("@/utils/web-focus", () => ({
  focusWithRetries: (input: unknown) => h.focusWithRetries(input),
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => h.compact,
}));
vi.mock("@/components/ui/shortcut", () => ({
  Shortcut: ({ chord }: { chord: string[][] }) => (
    <kbd>{chord.map((keys) => keys.join("+")).join(" ")}</kbd>
  ),
}));
vi.mock("@/components/ui/tooltip", async () => {
  const ReactModule = await import("react");
  return {
    Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
    TooltipContent: ({ children }: { children: ReactNode }) => (
      <span role="tooltip">{children}</span>
    ),
    TooltipTrigger: (props: {
      asChild?: boolean;
      children: ReactNode | ((state: { hovered: boolean }) => ReactNode);
      onPress?: () => void;
      disabled?: boolean;
      accessibilityLabel?: string;
      testID?: string;
      style?: unknown;
    }) => {
      const [hovered, setHovered] = ReactModule.useState(false);
      if (props.asChild) return <>{props.children}</>;
      const style = typeof props.style === "function" ? props.style({ hovered }) : props.style;
      return (
        <button
          aria-label={props.accessibilityLabel}
          data-testid={props.testID}
          data-style={JSON.stringify(style)}
          disabled={props.disabled}
          onClick={props.onPress}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          {typeof props.children === "function" ? props.children({ hovered }) : props.children}
        </button>
      );
    },
  };
});
vi.mock("@/components/ui/dropdown-menu", async () => {
  const ReactModule = await import("react");
  return {
    DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
    DropdownMenuTrigger: (props: {
      children: (state: { hovered: boolean }) => ReactNode;
      disabled?: boolean;
      accessibilityLabel?: string;
      testID?: string;
      style: (state: { hovered: boolean }) => unknown;
    }) => {
      const [hovered, setHovered] = ReactModule.useState(false);
      return (
        <button
          aria-label={props.accessibilityLabel}
          data-testid={props.testID}
          data-style={JSON.stringify(props.style({ hovered }))}
          disabled={props.disabled}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          {props.children({ hovered })}
        </button>
      );
    },
    DropdownMenuContent: (props: { children: ReactNode; testID: string; sheetTitle: string }) => (
      <div data-testid={props.testID} data-title={props.sheetTitle}>
        {props.children}
      </div>
    ),
    DropdownMenuItem: (props: {
      children: ReactNode;
      testID: string;
      disabled?: boolean;
      onSelect: () => void;
      leading: ReactNode;
    }) => (
      <button data-testid={props.testID} disabled={props.disabled} onClick={props.onSelect}>
        {props.leading}
        {props.children}
      </button>
    ),
  };
});
vi.mock("@/components/dictation-controls", () => ({
  DictationOverlay: (props: {
    status: string;
    isRecording: boolean;
    isProcessing: boolean;
    duration: number;
    errorText?: string;
    onCancel: () => void;
    onAccept: () => void;
    onAcceptAndSend: () => void;
    onRetry?: () => void;
    onDiscard?: () => void;
  }) => (
    <div
      data-testid="dictation-overlay"
      data-status={props.status}
      data-recording={String(props.isRecording)}
      data-processing={String(props.isProcessing)}
      data-duration={String(props.duration)}
    >
      {props.errorText ? <p data-testid="dictation-error">{props.errorText}</p> : null}
      <button data-testid="dictation-cancel" onClick={props.onCancel} />
      <button data-testid="dictation-accept" onClick={props.onAccept} />
      <button data-testid="dictation-accept-send" onClick={props.onAcceptAndSend} />
      {props.onRetry ? <button data-testid="dictation-retry" onClick={props.onRetry} /> : null}
      {props.onDiscard ? (
        <button data-testid="dictation-discard" onClick={props.onDiscard} />
      ) : null}
    </div>
  ),
}));
vi.mock("@/components/realtime-voice-overlay", () => ({
  RealtimeVoiceOverlay: (props: {
    isMuted: boolean;
    isSwitching: boolean;
    onToggleMute: () => void;
    onStop: () => void;
  }) => (
    <div
      data-testid="voice-overlay"
      data-muted={String(props.isMuted)}
      data-switching={String(props.isSwitching)}
    >
      <button data-testid="voice-overlay-mute" onClick={props.onToggleMute} />
      <button data-testid="voice-overlay-stop" onClick={props.onStop} />
    </div>
  ),
}));

interface DictationMock {
  isRecording: boolean;
  isRecordingActive: () => boolean;
  isProcessing: boolean;
  volume: number;
  duration: number;
  error: string | null;
  status: string;
  startDictation: ReturnType<typeof vi.fn>;
  cancelDictation: ReturnType<typeof vi.fn>;
  confirmDictation: ReturnType<typeof vi.fn>;
  retryFailedDictation: ReturnType<typeof vi.fn>;
  discardFailedDictation: ReturnType<typeof vi.fn>;
}

interface DictationOptions {
  onTranscript: (text: string, meta: { requestId: string }) => void;
  onError: (error: Error) => void;
  canStart: () => boolean;
  canConfirm: () => boolean;
}

interface VoiceMock {
  isMuted: boolean;
  isVoiceSwitching: boolean;
  isVoiceModeForAgent: ReturnType<typeof vi.fn>;
  startVoice: ReturnType<typeof vi.fn>;
  stopVoice: ReturnType<typeof vi.fn>;
  toggleMute: ReturnType<typeof vi.fn>;
}

function dictation(): DictationMock {
  return h.dictation as DictationMock;
}

function dictationOptions(): DictationOptions {
  return h.dictationOptions as DictationOptions;
}

function useVoice(overrides: Partial<VoiceMock> = {}): VoiceMock {
  const voice: VoiceMock = {
    isMuted: false,
    isVoiceSwitching: false,
    isVoiceModeForAgent: vi.fn(() => false),
    startVoice: vi.fn(async () => undefined),
    stopVoice: vi.fn(async () => undefined),
    toggleMute: vi.fn(),
    ...overrides,
  };
  h.voice = voice;
  return voice;
}

function createClient(isConnected = true) {
  return { isConnected, cancelAgent: vi.fn(async () => undefined) };
}

interface Harness {
  ref: React.RefObject<MessageInputRef | null>;
  onSubmit: ReturnType<typeof vi.fn>;
  onQueue: ReturnType<typeof vi.fn>;
  onChangeText: ReturnType<typeof vi.fn>;
  textarea: () => HTMLTextAreaElement;
  rerender: (
    next?: Partial<MessageInputProps>,
    scope?: { isPaneFocused?: boolean; isActiveComposer?: boolean },
  ) => void;
  unmount: () => void;
}

const INITIAL_REPLACEMENT: TextReplacement = { kind: "initial", key: "initial", text: "" };

function mount(
  overrides: Partial<MessageInputProps> = {},
  initialScope: { isPaneFocused?: boolean; isActiveComposer?: boolean } = {},
): Harness {
  const ref = createRef<MessageInputRef>();
  const onSubmit = vi.fn();
  const onQueue = vi.fn();
  const onChangeText = vi.fn();
  let props: Partial<MessageInputProps> = overrides;
  let scope = { isPaneFocused: true, isActiveComposer: true, ...initialScope };
  const element = () => (
    <ComposerKeyboardScopeProvider {...scope}>
      <MessageInput
        ref={ref}
        value=""
        onChangeText={onChangeText}
        onSubmit={onSubmit}
        onQueue={onQueue}
        attachments={[]}
        cwd="/repo"
        attachmentMenuItems={[]}
        client={createClient() as unknown as DaemonClient}
        defaultSendBehavior="interrupt"
        textReplacement={INITIAL_REPLACEMENT}
        voiceServerId="server-1"
        voiceAgentId="agent-1"
        {...props}
      />
    </ComposerKeyboardScopeProvider>
  );
  const view = render(element());
  return {
    ref,
    onSubmit,
    onQueue,
    onChangeText,
    textarea: () => screen.getByRole("textbox") as HTMLTextAreaElement,
    rerender: (next = {}, nextScope = {}) => {
      props = { ...props, ...next };
      scope = { ...scope, ...nextScope };
      view.rerender(element());
    },
    unmount: () => view.unmount(),
  };
}

function type(harness: Harness, text: string): void {
  fireEvent.change(harness.textarea(), { target: { value: text } });
}

function press(harness: Harness, key: string, modifiers: Record<string, unknown> = {}): boolean {
  return fireEvent.keyDown(harness.textarea(), { key, ...modifiers });
}

function sendButton(name = "Send message"): HTMLButtonElement {
  return screen.getByRole("button", { name }) as HTMLButtonElement;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.compact = false;
  h.finePointer = true;
  h.toastError = vi.fn();
  h.voice = null;
  h.shortcuts = {};
  h.dictation = {
    isRecording: false,
    isRecordingActive: () => (h.dictation as DictationMock).isRecording,
    isProcessing: false,
    volume: 0,
    duration: 0,
    error: null,
    status: "idle",
    startDictation: vi.fn(async () => undefined),
    cancelDictation: vi.fn(async () => undefined),
    confirmDictation: vi.fn(async () => undefined),
    retryFailedDictation: vi.fn(async () => undefined),
    discardFailedDictation: vi.fn(),
  };
  h.dictationOptions = null;
  h.heightArgs = null;
  h.heightResult = {
    mode: "measured",
    style: { height: 46 },
    scrollEnabled: false,
    onTextChange: vi.fn(),
    reset: vi.fn(),
  };
  h.iosSubmit = null;
  h.pasteImages = null;
  h.unavailable = null;
  h.focusWithRetries = vi.fn(() => () => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession("server-1");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MessageInput sending", () => {
  it("shows the send button once there is text and submits the trimmed message", () => {
    const harness = mount();
    expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();

    type(harness, "  ship it  ");
    expect(harness.onChangeText).toHaveBeenLastCalledWith("  ship it  ");
    fireEvent.click(sendButton());

    expect(harness.onSubmit).toHaveBeenCalledWith({
      text: "ship it",
      attachments: [],
      cwd: "/repo",
      forceSend: undefined,
    });
    expect((h.heightResult as { reset: ReturnType<typeof vi.fn> }).reset).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
  });

  it("submits on Enter but not on Shift+Enter or while an IME is composing", () => {
    const harness = mount();
    type(harness, "hello");

    press(harness, "Enter", { shiftKey: true });
    press(harness, "Enter", { isComposing: true });
    press(harness, "Enter", { keyCode: 229 });
    press(harness, "a");
    expect(harness.onSubmit).not.toHaveBeenCalled();

    const notPrevented = press(harness, "Enter");

    expect(notPrevented).toBe(false);
    expect(harness.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: "hello" }));
  });

  it("leaves Enter to insert a newline on a compact screen", () => {
    h.compact = true;
    const harness = mount();
    type(harness, "hello");

    expect(press(harness, "Enter")).toBe(true);
    expect(harness.onSubmit).not.toHaveBeenCalled();
  });

  it("does not submit an empty message unless the host allows it", () => {
    const harness = mount();
    press(harness, "Enter");
    expect(harness.onSubmit).not.toHaveBeenCalled();

    harness.rerender({ allowEmptySubmit: true });
    fireEvent.click(sendButton());
    expect(harness.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: "" }));
  });

  it("can send attachments or external content without any text", () => {
    const attachments: ComposerAttachment[] = [
      { kind: "workspace_file", path: "a.ts", selection: { kind: "whole_file" } },
    ];
    const harness = mount({ attachments });

    fireEvent.click(sendButton());
    expect(harness.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ text: "", attachments }),
    );

    harness.rerender({ attachments: [], hasExternalContent: true });
    fireEvent.click(sendButton());
    expect(harness.onSubmit).toHaveBeenCalledTimes(2);
  });

  it("keeps the text and the grown height when the host preserves the draft on submit", () => {
    const harness = mount({ preserveHeightOnSubmit: true });
    type(harness, "create workspace");

    fireEvent.click(sendButton());

    expect(harness.onSubmit).toHaveBeenCalledTimes(1);
    expect((h.heightResult as { reset: ReturnType<typeof vi.fn> }).reset).not.toHaveBeenCalled();
    expect(sendButton()).toBeTruthy();
  });

  it("ignores Enter and the button while submit is disabled", () => {
    const harness = mount({ isSubmitDisabled: true });
    type(harness, "hello");

    press(harness, "Enter");

    expect(harness.onSubmit).not.toHaveBeenCalled();
    expect(sendButton().disabled).toBe(true);
  });

  it("turns the loading button into an interrupt when the host can cancel", () => {
    const onSubmitLoadingPress = vi.fn();
    const harness = mount({ isSubmitLoading: true });
    expect(sendButton().disabled).toBe(true);

    harness.rerender({ onSubmitLoadingPress });
    const interrupt = screen.getByRole("button", { name: "Interrupt agent" }) as HTMLButtonElement;
    expect(interrupt.disabled).toBe(false);
    fireEvent.click(interrupt);

    expect(onSubmitLoadingPress).toHaveBeenCalledTimes(1);
    expect(harness.onSubmit).not.toHaveBeenCalled();
  });

  it("labels the submit button for the caller and shows its label, icon choice and tooltip", () => {
    const harness = mount({
      allowEmptySubmit: true,
      submitButtonAccessibilityLabel: "Run command",
      submitButtonTestID: "run",
      submitLabel: "Run",
    });
    const button = screen.getByTestId("run");
    expect(button.getAttribute("aria-label")).toBe("Run command");
    expect(button.textContent).toBe("Run");
    expect(
      screen.getAllByRole("tooltip").some((tip) => tip.textContent === "Run commandEnter"),
    ).toBe(true);

    harness.rerender({ submitLabel: undefined, submitIcon: "return" });
    expect(screen.getByTestId("run").textContent).toBe("");
  });
});

describe("MessageInput while the agent is running", () => {
  it("shows the host's stop action until there is something to send", () => {
    const harness = mount({
      isAgentRunning: true,
      activeActionContent: <button data-testid="stop-agent" />,
    });
    expect(screen.getByTestId("stop-agent")).toBeTruthy();

    type(harness, "one more thing");

    expect(screen.queryByTestId("stop-agent")).toBeNull();
    expect(sendButton("Send and interrupt")).toBeTruthy();
  });

  it("sends immediately on Enter and queues on Ctrl+Enter when sending interrupts", () => {
    const harness = mount({ isAgentRunning: true });
    type(harness, "stop and do this");

    press(harness, "Enter", { ctrlKey: true });
    expect(harness.onQueue).toHaveBeenCalledWith({
      text: "stop and do this",
      attachments: [],
      cwd: "/repo",
    });
    expect(harness.onSubmit).not.toHaveBeenCalled();

    press(harness, "Enter");
    expect(harness.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ text: "stop and do this", forceSend: true }),
    );
  });

  it("queues on Enter and sends on Cmd+Enter when the user prefers queueing", () => {
    const harness = mount({ isAgentRunning: true, defaultSendBehavior: "queue" });
    type(harness, "later");
    expect(sendButton("Queue message")).toBeTruthy();
    expect(screen.getAllByRole("tooltip").some((tip) => tip.textContent === "QueueEnter")).toBe(
      true,
    );

    press(harness, "Enter");
    expect(harness.onQueue).toHaveBeenCalledTimes(1);

    press(harness, "Enter", { metaKey: true });
    expect(harness.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ forceSend: true }));
  });

  it("names steering on the send button and does not queue an empty message", () => {
    const harness = mount({ isAgentRunning: true, defaultSendBehavior: "steer" });
    press(harness, "Enter", { ctrlKey: true });
    expect(harness.onQueue).not.toHaveBeenCalled();

    type(harness, "nudge");
    expect(sendButton("Send and steer")).toBeTruthy();
  });

  it("ignores the alternate send while submit is disabled", () => {
    const harness = mount({ isAgentRunning: true, disabled: true });
    type(harness, "blocked");

    press(harness, "Enter", { ctrlKey: true });

    expect(harness.onQueue).not.toHaveBeenCalled();
  });
});

describe("MessageInput key handling", () => {
  it("lets the host claim a key before the input acts on it", () => {
    const onKeyPress = vi.fn((event: { key: string }) => event.key === "Enter");
    const harness = mount({ onKeyPress });
    type(harness, "/he");

    press(harness, "Enter");

    expect(onKeyPress).toHaveBeenCalledWith(
      expect.objectContaining({ key: "Enter", input: expect.objectContaining({ text: "/he" }) }),
    );
    expect(harness.onSubmit).not.toHaveBeenCalled();

    const prevented = vi.fn();
    onKeyPress.mockImplementation((event: { key: string; preventDefault?: () => void }) => {
      event.preventDefault?.();
      prevented();
      return true;
    });
    expect(press(harness, "Tab")).toBe(false);
    expect(prevented).toHaveBeenCalledTimes(1);
  });

  it("recalls sent prompts with the arrow keys and returns to the draft", () => {
    const harness = mount();
    type(harness, "first prompt");
    press(harness, "Enter");
    act(() => harness.ref.current?.replaceText(""));
    type(harness, "second prompt");
    press(harness, "Enter");
    act(() => harness.ref.current?.replaceText(""));

    expect(press(harness, "ArrowDown")).toBe(true);
    expect(press(harness, "ArrowUp")).toBe(false);
    expect(harness.textarea().value).toBe("second prompt");
    press(harness, "ArrowUp");
    expect(harness.textarea().value).toBe("first prompt");
    press(harness, "ArrowDown");
    expect(harness.textarea().value).toBe("second prompt");
    press(harness, "ArrowDown");
    expect(harness.textarea().value).toBe("");
    expect(harness.onChangeText).toHaveBeenLastCalledWith("");
  });

  it("recalls the conversation's prompts in an editor that has sent nothing yet", () => {
    const harness = mount({ getPromptHistory: () => ["first prompt", "second prompt"] });

    expect(press(harness, "ArrowUp")).toBe(false);
    expect(harness.textarea().value).toBe("second prompt");
    press(harness, "ArrowUp");
    expect(harness.textarea().value).toBe("first prompt");
    press(harness, "ArrowDown");
    press(harness, "ArrowDown");
    expect(harness.textarea().value).toBe("");
  });

  it("keeps the arrow keys for caret movement inside a draft or with modifiers", () => {
    const harness = mount();
    type(harness, "sent");
    press(harness, "Enter");
    act(() => harness.ref.current?.replaceText(""));
    type(harness, "a draft\nwith lines");
    harness.textarea().setSelectionRange(4, 4);

    expect(press(harness, "ArrowUp")).toBe(true);
    expect(press(harness, "ArrowUp", { altKey: true })).toBe(true);
    expect(harness.textarea().value).toBe("a draft\nwith lines");

    harness.textarea().setSelectionRange(0, 0);
    expect(press(harness, "ArrowUp")).toBe(false);
    expect(harness.textarea().value).toBe("sent");
  });

  it("reports the caret to the host", () => {
    const onSelectionChange = vi.fn();
    const harness = mount({ onSelectionChange });
    type(harness, "hello");
    harness.textarea().setSelectionRange(1, 3);

    fireEvent.select(harness.textarea());

    expect(onSelectionChange).toHaveBeenCalledWith({ start: 1, end: 3 });
    expect(harness.ref.current?.getInputSnapshot()).toEqual({
      text: "hello",
      selection: { start: 1, end: 3 },
    });
  });

  it("enables the iOS hardware-keyboard submit only while focused and able to send", () => {
    const harness = mount();
    type(harness, "from a keyboard");
    expect(h.iosSubmit).toMatchObject({ isEnabled: false });

    fireEvent.focus(harness.textarea());
    expect(h.iosSubmit).toMatchObject({ isEnabled: true });
    act(() => (h.iosSubmit as { onSubmit: () => void }).onSubmit());
    expect(harness.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ text: "from a keyboard" }),
    );

    harness.rerender({ disabled: true });
    expect(h.iosSubmit).toMatchObject({ isEnabled: false });
  });
});

describe("MessageInput editor handle", () => {
  it("exposes focus, text and replacement to the host", () => {
    const harness = mount();
    const handle = harness.ref.current;
    if (!handle) throw new Error("the input did not expose its handle");

    act(() => handle.focus());
    expect(document.activeElement).toBe(harness.textarea());
    expect(handle.getNativeElement?.()).toBe(harness.textarea());
    act(() => handle.blur());
    expect(document.activeElement).not.toBe(harness.textarea());

    act(() => handle.replaceText("replaced text", { start: 2, end: 4 }));
    expect(harness.textarea().value).toBe("replaced text");
    expect(handle.getText()).toBe("replaced text");
    expect(handle.getInputSnapshot().selection).toEqual({ start: 2, end: 4 });
    expect(harness.onChangeText).toHaveBeenLastCalledWith("replaced text");
    expect(sendButton()).toBeTruthy();
    expect(
      (h.heightResult as { onTextChange: ReturnType<typeof vi.fn> }).onTextChange,
    ).toHaveBeenLastCalledWith("", "replaced text");

    act(() => handle.replaceText(""));
    expect(harness.textarea().value).toBe("");
    expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
    expect(handle.runKeyboardAction("focus")).toBe(true);
    expect(document.activeElement).toBe(harness.textarea());
  });

  it("applies text the draft owner hands over and keeps prompt history unless it was a new draft", () => {
    const harness = mount();
    type(harness, "remember me");
    press(harness, "Enter");

    harness.rerender({ textReplacement: { kind: "replace", key: "r1", text: "from the owner" } });
    expect(harness.textarea().value).toBe("from the owner");
    expect(sendButton()).toBeTruthy();

    harness.rerender({ textReplacement: { kind: "replace", key: "r2", text: "" } });
    expect(harness.textarea().value).toBe("");
    press(harness, "ArrowUp");
    expect(harness.textarea().value).toBe("remember me");

    harness.rerender({ textReplacement: { kind: "hydrated", key: "h1", text: "another draft" } });
    expect(harness.textarea().value).toBe("another draft");
    harness.rerender({ textReplacement: { kind: "hydrated", key: "h2", text: "" } });
    expect(press(harness, "ArrowUp")).toBe(true);
    expect(harness.textarea().value).toBe("");
  });

  it("tells the host when the editor gains and loses focus, and on unmount", () => {
    const onFocusChange = vi.fn();
    const harness = mount({ onFocusChange });

    fireEvent.focus(harness.textarea());
    fireEvent.blur(harness.textarea());
    expect(onFocusChange.mock.calls).toEqual([[true], [false]]);

    harness.unmount();
    expect(onFocusChange).toHaveBeenLastCalledWith(false);
    expect(onFocusChange).toHaveBeenCalledTimes(3);
  });

  it("carries the caret and focus across a remount of the same editing session", () => {
    const editingSession = new ComposerEditingSession();
    const first = mount({ editingSession, value: "carry this over" });
    first.textarea().setSelectionRange(3, 7);
    fireEvent.focus(first.textarea());
    first.unmount();

    const second = mount({ editingSession, value: "carry this over" });

    expect(second.textarea().selectionStart).toBe(3);
    expect(second.textarea().selectionEnd).toBe(7);
    expect(document.activeElement).toBe(second.textarea());

    second.rerender({ textReplacement: { kind: "hydrated", key: "h1", text: "carry" } });
    expect(second.textarea().value).toBe("carry");
    expect(second.textarea().selectionStart).toBe(3);
    expect(second.textarea().selectionEnd).toBe(5);
  });

  it("does not restore focus across a remount for touch users", () => {
    h.finePointer = false;
    const editingSession = new ComposerEditingSession();
    const first = mount({ editingSession, value: "text" });
    fireEvent.focus(first.textarea());
    first.unmount();

    const second = mount({ editingSession, value: "text" });

    expect(document.activeElement).not.toBe(second.textarea());
  });
});

describe("MessageInput URLs", () => {
  const url = "https://example.com/reports/2026/quarter-4/regional/sales-by-team/summary.html#q4";
  const marked = () =>
    [...document.querySelectorAll("[data-composer-link-highlights] span")].map(
      (mark) => mark.textContent,
    );

  it("shows a long URL in full, marks it and sends it", () => {
    const harness = mount({ value: `read ${url}` });
    expect(harness.textarea().value).toBe(`read ${url}`);
    expect((h.heightArgs as { getText: () => string }).getText()).toBe(`read ${url}`);
    expect(marked()).toEqual([url]);

    press(harness, "Enter");
    expect(harness.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: `read ${url}` }));
  });

  it("gives the host the text and carets the editor holds", () => {
    const onKeyPress = vi.fn(() => false);
    const harness = mount({ onKeyPress });
    type(harness, `${url} and more`);

    expect(harness.textarea().value).toBe(`${url} and more`);
    expect(harness.onChangeText).toHaveBeenLastCalledWith(`${url} and more`);
    expect(
      (h.heightResult as { onTextChange: ReturnType<typeof vi.fn> }).onTextChange,
    ).toHaveBeenLastCalledWith("", `${url} and more`);

    // A caret in the middle of the URL is a caret in the text.
    harness.textarea().setSelectionRange(40, url.length + 4);
    expect(harness.ref.current?.getInputSnapshot()).toEqual({
      text: `${url} and more`,
      selection: { start: 40, end: url.length + 4 },
    });
    press(harness, "a");
    expect(onKeyPress).toHaveBeenLastCalledWith(
      expect.objectContaining({
        input: { text: `${url} and more`, selection: { start: 40, end: url.length + 4 } },
      }),
    );
  });

  it("marks the URLs in text the draft owner hands over", () => {
    const harness = mount();
    harness.rerender({ textReplacement: { kind: "replace", key: "r1", text: `see ${url}` } });
    expect(harness.textarea().value).toBe(`see ${url}`);
    expect(marked()).toEqual([url]);

    act(() => harness.ref.current?.replaceText(`${url} x`, { start: url.length, end: url.length }));
    expect(harness.textarea().value).toBe(`${url} x`);
    expect(harness.textarea().selectionStart).toBe(url.length);
    expect(harness.onChangeText).toHaveBeenLastCalledWith(`${url} x`);
    expect(marked()).toEqual([url]);
  });

  it("marks nothing in a terminal prompt", () => {
    const harness = mount({ inputMode: "terminal", value: `curl ${url}` });
    expect(harness.textarea().value).toBe(`curl ${url}`);
    type(harness, `curl ${url} -o out`);
    expect(harness.textarea().value).toBe(`curl ${url} -o out`);
    expect(document.querySelector("[data-composer-link-highlights]")).toBeNull();
  });

  it("carries a selection inside a URL across a remount", () => {
    const editingSession = new ComposerEditingSession();
    const first = mount({ editingSession, value: `${url} tail` });
    first.textarea().setSelectionRange(40, url.length + 5);
    first.unmount();

    const second = mount({ editingSession, value: `${url} tail` });
    expect(second.textarea().selectionStart).toBe(40);
    expect(second.textarea().selectionEnd).toBe(url.length + 5);
  });
});

describe("MessageInput pane focus", () => {
  it("returns focus to the editor when a mouse user comes back to its pane", () => {
    const harness = mount();
    act(() => harness.ref.current?.focus());
    fireEvent.focus(harness.textarea());
    harness.rerender({}, { isPaneFocused: false });
    harness.textarea().blur();
    fireEvent.blur(harness.textarea());

    harness.rerender({}, { isPaneFocused: true });

    expect(document.activeElement).toBe(harness.textarea());
  });

  it("does not return focus after the user dismissed the editor in the active pane", () => {
    const harness = mount();
    fireEvent.focus(harness.textarea());
    fireEvent.blur(harness.textarea());
    harness.rerender({}, { isPaneFocused: false });

    harness.rerender({}, { isPaneFocused: true });

    expect(document.activeElement).not.toBe(harness.textarea());
  });

  it("blurs a touch user's editor as soon as its pane is hidden", () => {
    h.finePointer = false;
    const harness = mount();
    act(() => harness.ref.current?.focus());
    expect(document.activeElement).toBe(harness.textarea());

    harness.rerender({}, { isPaneFocused: false });

    expect(document.activeElement).not.toBe(harness.textarea());
  });

  it("autofocuses on request only in the focused pane, and again when the key changes", () => {
    const harness = mount({ autoFocus: true, autoFocusKey: "a" }, { isPaneFocused: false });
    expect(h.focusWithRetries).not.toHaveBeenCalled();

    harness.rerender({}, { isPaneFocused: true });
    expect(h.focusWithRetries).toHaveBeenCalledTimes(1);
    const request = (h.focusWithRetries as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
      focus: () => void;
      isFocused: () => boolean;
      deferInitialAttempt: boolean;
    };
    expect(request.deferInitialAttempt).toBe(true);
    expect(request.isFocused()).toBe(false);
    act(() => request.focus());
    expect(request.isFocused()).toBe(true);

    harness.rerender({ autoFocusKey: "b" });
    expect(h.focusWithRetries).toHaveBeenCalledTimes(2);
  });

  it("hints at the focus shortcut while the empty editor is unfocused in the active composer", () => {
    h.shortcuts = { "focus-message-input": [["Mod", "L"]] };
    const harness = mount();
    const hint = screen.getByText(/to focus$/);
    expect(hint.textContent?.length).toBeGreaterThan(" to focus".length);

    fireEvent.focus(harness.textarea());
    expect(screen.queryByText(/to focus$/)).toBeNull();

    fireEvent.blur(harness.textarea());
    harness.rerender({}, { isActiveComposer: false });
    expect(screen.queryByText(/to focus$/)).toBeNull();
  });
});

describe("MessageInput attachments menu", () => {
  const items = [
    { id: "image", label: "Add image", onSelect: vi.fn(), icon: <i data-testid="image-icon" /> },
    { id: "file", label: "Upload file", onSelect: vi.fn(), disabled: true },
  ];

  it("lists the host's attachment actions and runs the chosen one", () => {
    const onAttachButtonRef = vi.fn();
    mount({ attachmentMenuItems: items, onAttachButtonRef });

    expect(screen.getByTestId("message-input-attachment-menu").getAttribute("data-title")).toBe(
      "Add attachment",
    );
    const imageItem = screen.getByTestId("message-input-attachment-menu-item-image");
    expect(imageItem.textContent).toBe("Add image");
    expect(screen.getByTestId("image-icon")).toBeTruthy();
    fireEvent.click(imageItem);
    expect(items[0].onSelect).toHaveBeenCalledTimes(1);
    expect(
      (screen.getByTestId("message-input-attachment-menu-item-file") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(onAttachButtonRef.mock.calls.at(-1)?.[0] instanceof HTMLElement).toBe(true);

    const trigger = screen.getByTestId("message-input-attach-button") as HTMLButtonElement;
    expect(trigger.getAttribute("aria-label")).toBe("Add attachment");
    expect(trigger.disabled).toBe(false);
    const idleStyle = trigger.getAttribute("data-style");
    fireEvent.mouseEnter(trigger);
    expect(trigger.getAttribute("data-style")).not.toBe(idleStyle);
  });

  it("disables the menu while the host is disconnected or the input is disabled", () => {
    const harness = mount({
      attachmentMenuItems: items,
      client: createClient(false) as unknown as DaemonClient,
    });
    expect((screen.getByTestId("message-input-attach-button") as HTMLButtonElement).disabled).toBe(
      true,
    );

    harness.rerender({ client: createClient() as unknown as DaemonClient, disabled: true });
    expect((screen.getByTestId("message-input-attach-button") as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("has no attachment or voice controls in a terminal prompt", () => {
    mount({ attachmentMenuItems: items, inputMode: "terminal" });

    expect(screen.queryByTestId("message-input-attach-button")).toBeNull();
    expect(screen.queryByRole("button", { name: "Start dictation" })).toBeNull();
    expect(screen.getByRole("textbox").getAttribute("aria-label")).toBe("Terminal prompt");
  });

  it("passes paste handling the editor element and the connection state", () => {
    const onAddImages = vi.fn();
    const trackImagePasteSave = vi.fn();
    const harness = mount({ onAddImages, trackImagePasteSave });

    expect((h.pasteImages as { textarea: unknown }).textarea).toBe(harness.textarea());
    expect(h.pasteImages).toMatchObject({
      isConnected: true,
      disabled: false,
      isDictating: false,
      isRealtimeVoiceForCurrentAgent: false,
      onAddImages,
      trackImagePasteSave,
    });
  });
});

describe("MessageInput dictation", () => {
  it("starts dictation from the microphone button", async () => {
    h.shortcuts = { "dictation-toggle": [["Mod", "D"]] };
    mount();
    const mic = screen.getByRole("button", { name: "Start dictation" });
    expect(screen.getAllByRole("tooltip").some((tip) => tip.textContent === "DictationMod+D")).toBe(
      true,
    );

    await act(async () => {
      fireEvent.click(mic);
    });

    expect(dictation().startDictation).toHaveBeenCalledTimes(1);
    expect(dictationOptions().canStart()).toBe(true);
    expect(dictationOptions().canConfirm()).toBe(true);
  });

  it("explains why dictation is unavailable instead of starting it", async () => {
    h.unavailable = "Dictation needs a speech model on this host";
    mount();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start dictation" }));
    });

    expect(h.toastError).toHaveBeenCalledWith("Dictation needs a speech model on this host");
    expect(dictation().startDictation).not.toHaveBeenCalled();
    expect(dictationOptions().canStart()).toBe(false);
  });

  it("does not start dictation before the host is ready for it", async () => {
    const harness = mount({ isReadyForDictation: false });
    const mic = screen.getByRole("button", { name: "Start dictation" }) as HTMLButtonElement;
    expect(mic.disabled).toBe(true);

    await act(async () => {
      harness.ref.current?.runKeyboardAction("dictation-toggle");
    });

    expect(dictation().startDictation).not.toHaveBeenCalled();
  });

  it("shows the recording overlay, locks the editor and cancels from the microphone button", async () => {
    dictation().isRecording = true;
    dictation().status = "recording";
    dictation().duration = 12;
    const harness = mount();

    const overlay = screen.getByTestId("dictation-overlay");
    expect(overlay.getAttribute("data-recording")).toBe("true");
    expect(overlay.getAttribute("data-duration")).toBe("12");
    expect(harness.textarea().readOnly).toBe(true);
    expect(h.pasteImages).toMatchObject({ isDictating: true });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop dictation" }));
    });
    expect(dictation().cancelDictation).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByTestId("dictation-cancel"));
    });
    expect(dictation().cancelDictation).toHaveBeenCalledTimes(2);
  });

  it("appends an accepted transcript to the draft without sending it", async () => {
    dictation().isRecording = true;
    dictation().status = "recording";
    const harness = mount();
    type(harness, "note:");

    await act(async () => {
      fireEvent.click(screen.getByTestId("dictation-accept"));
    });
    expect(dictation().confirmDictation).toHaveBeenCalledTimes(1);
    act(() => dictationOptions().onTranscript("buy milk", { requestId: "r1" }));

    expect(harness.textarea().value).toBe("note: buy milk");
    expect(harness.onSubmit).not.toHaveBeenCalled();
  });

  it("sends the transcript straight away when the user accepts and sends", async () => {
    dictation().isRecording = true;
    dictation().status = "recording";
    const harness = mount();

    await act(async () => {
      fireEvent.click(screen.getByTestId("dictation-accept-send"));
    });
    act(() => dictationOptions().onTranscript("run the tests", { requestId: "r1" }));

    expect(harness.onSubmit).toHaveBeenCalledWith({
      text: "run the tests",
      attachments: [],
      cwd: "/repo",
      forceSend: undefined,
    });

    act(() => harness.ref.current?.replaceText(""));
    press(harness, "ArrowUp");
    expect(harness.textarea().value).toBe("run the tests");
  });

  it("queues a spoken message when the user queues behind a running agent", async () => {
    dictation().isRecording = true;
    dictation().status = "recording";
    const harness = mount({ isAgentRunning: true, defaultSendBehavior: "queue" });

    expect(harness.ref.current?.runKeyboardAction("send")).toBe(true);
    act(() => dictationOptions().onTranscript("queue this", { requestId: "r1" }));

    expect(dictation().confirmDictation).toHaveBeenCalledTimes(1);
    expect(harness.onQueue).toHaveBeenCalledWith({
      text: "queue this",
      attachments: [],
      cwd: "/repo",
    });
    expect(harness.onSubmit).not.toHaveBeenCalled();
  });

  it("forgets a pending auto-send once the recording ends without a transcript", async () => {
    dictation().isRecording = true;
    dictation().status = "recording";
    const harness = mount();
    await act(async () => {
      fireEvent.click(screen.getByTestId("dictation-accept-send"));
    });

    dictation().isRecording = false;
    dictation().status = "idle";
    harness.rerender();
    act(() => dictationOptions().onTranscript("late words", { requestId: "r2" }));

    expect(harness.onSubmit).not.toHaveBeenCalled();
    expect(harness.textarea().value).toBe("late words");
  });

  it("offers retry and discard after a failed transcription and reports dictation errors", () => {
    dictation().status = "failed";
    dictation().error = "transcription timed out";
    mount();

    expect(screen.getByTestId("dictation-error").textContent).toBe("transcription timed out");
    fireEvent.click(screen.getByTestId("dictation-retry"));
    fireEvent.click(screen.getByTestId("dictation-discard"));
    expect(dictation().retryFailedDictation).toHaveBeenCalledTimes(1);
    expect(dictation().discardFailedDictation).toHaveBeenCalledTimes(1);

    act(() => dictationOptions().onError(new Error("microphone unplugged")));
    expect(h.toastError).toHaveBeenCalledWith("microphone unplugged");
  });

  it("handles the dictation shortcuts", () => {
    const harness = mount();
    const handle = harness.ref.current;
    if (!handle) throw new Error("the input did not expose its handle");

    expect(handle.runKeyboardAction("send")).toBe(false);
    expect(handle.runKeyboardAction("dictation-cancel")).toBe(false);
    expect(handle.runKeyboardAction("dictation-toggle")).toBe(true);

    dictation().isRecording = true;
    harness.rerender();
    expect(harness.ref.current?.runKeyboardAction("dictation-cancel")).toBe(true);
    expect(dictation().cancelDictation).toHaveBeenCalledTimes(1);
    expect(harness.ref.current?.runKeyboardAction("dictation-confirm")).toBe(true);
    expect(dictation().confirmDictation).toHaveBeenCalledTimes(1);
  });
});

describe("MessageInput realtime voice", () => {
  it("replaces the editor with the voice overlay and mutes from the microphone button", async () => {
    h.shortcuts = { "voice-mute-toggle": [["Mod", "M"]] };
    const voice = useVoice({ isVoiceModeForAgent: vi.fn(() => true) });
    const harness = mount();

    expect(screen.getByTestId("voice-overlay").getAttribute("data-muted")).toBe("false");
    expect(harness.textarea().readOnly).toBe(true);
    expect(voice.isVoiceModeForAgent).toHaveBeenCalledWith("server-1", "agent-1");
    expect(
      screen.getAllByRole("tooltip").some((tip) => tip.textContent === "Mute voiceMod+M"),
    ).toBe(true);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Mute Voice mode" }));
    });
    fireEvent.click(screen.getByTestId("voice-overlay-mute"));
    expect(harness.ref.current?.runKeyboardAction("voice-mute-toggle")).toBe(true);
    expect(voice.toggleMute).toHaveBeenCalledTimes(3);

    h.voice = { ...voice, isMuted: true };
    harness.rerender();
    expect(screen.getByRole("button", { name: "Unmute Voice mode" })).toBeTruthy();
    expect(screen.getByTestId("voice-overlay").getAttribute("data-muted")).toBe("true");
  });

  it("stops voice mode, interrupting a running agent first", async () => {
    const voice = useVoice({ isVoiceModeForAgent: vi.fn(() => true) });
    const client = createClient();
    mount({ isAgentRunning: true, client: client as unknown as DaemonClient });

    await act(async () => {
      fireEvent.click(screen.getByTestId("voice-overlay-stop"));
    });

    expect(client.cancelAgent).toHaveBeenCalledWith("agent-1");
    expect(voice.stopVoice).toHaveBeenCalledTimes(1);
  });

  it("reports a failure to stop voice mode", async () => {
    useVoice({
      isVoiceModeForAgent: vi.fn(() => true),
      stopVoice: vi.fn(async () => {
        throw new Error("voice session stuck");
      }),
    });
    const harness = mount();

    await act(async () => {
      harness.ref.current?.runKeyboardAction("voice-toggle");
    });

    expect(h.toastError).toHaveBeenCalledWith("voice session stuck");
  });

  it("starts voice mode from the shortcut through the host, or directly without one", async () => {
    const voice = useVoice();
    const onStartRealtimeVoice = vi.fn();
    const editingSession = new ComposerEditingSession();
    editingSession.setFullscreen(true);
    const harness = mount({ onStartRealtimeVoice, editingSession });

    expect(harness.ref.current?.runKeyboardAction("voice-toggle")).toBe(true);
    expect(onStartRealtimeVoice).toHaveBeenCalledTimes(1);
    expect(editingSession.getFullscreen()).toBe(false);
    expect(harness.ref.current?.runKeyboardAction("voice-mute-toggle")).toBe(true);
    expect(voice.toggleMute).not.toHaveBeenCalled();

    harness.rerender({ onStartRealtimeVoice: undefined });
    await act(async () => {
      harness.ref.current?.runKeyboardAction("voice-toggle");
    });
    expect(voice.startVoice).toHaveBeenCalledWith("server-1", "agent-1");
  });

  it("reports a failed direct start and refuses to start over a running agent", async () => {
    const voice = useVoice({ startVoice: vi.fn(async () => Promise.reject("no microphone")) });
    const harness = mount();

    await act(async () => {
      harness.ref.current?.runKeyboardAction("voice-toggle");
    });
    expect(h.toastError).toHaveBeenCalledWith("no microphone");

    harness.rerender({ isAgentRunning: true });
    act(() => {
      harness.ref.current?.runKeyboardAction("voice-toggle");
    });
    expect(h.toastError).toHaveBeenCalledWith("Interrupt the agent before starting voice mode");
    expect(voice.startVoice).toHaveBeenCalledTimes(1);
  });

  it("ignores the voice shortcut while switching, disconnected or without a voice runtime", () => {
    const harness = mount();
    expect(harness.ref.current?.runKeyboardAction("voice-toggle")).toBe(true);

    const voice = useVoice({ isVoiceSwitching: true });
    harness.rerender();
    harness.ref.current?.runKeyboardAction("voice-toggle");
    harness.rerender({ client: createClient(false) as unknown as DaemonClient });
    harness.ref.current?.runKeyboardAction("voice-toggle");

    expect(voice.startVoice).not.toHaveBeenCalled();
    expect(voice.isVoiceModeForAgent).toHaveBeenCalled();
  });
});

describe("MessageInput presentation", () => {
  it("renders read-only content as static text on the same surface", () => {
    mount({ readOnly: true, value: "npm run build" });

    expect(screen.getByTestId("composer-readonly-content").textContent).toBe("npm run build");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("uses the placeholder it is given, or a generic one", () => {
    const harness = mount({ placeholder: "Ask anything" });
    expect(harness.textarea().placeholder).toBe("Ask anything");

    harness.rerender({ placeholder: undefined });
    expect(harness.textarea().placeholder).toBe("Message...");
    expect(harness.textarea().getAttribute("aria-label")).toBe("Message agent...");
  });

  it("follows the placeholder with its suffix only while the focused editor is empty", () => {
    const harness = mount({
      placeholder: "run the tests",
      placeholderSuffix: <i data-testid="suffix" />,
    });
    const suffix = () => screen.queryByTestId("suffix");
    // Unfocused, the key it names would not reach the editor.
    expect(suffix()).toBeNull();
    fireEvent.focus(harness.textarea());
    expect(suffix()).not.toBeNull();
    expect(suffix()?.parentElement?.getAttribute("aria-hidden")).toBe("true");

    // Any text hides the placeholder, a space included; clearing it brings both back.
    type(harness, " ");
    expect(suffix()).toBeNull();
    type(harness, "");
    expect(suffix()).not.toBeNull();
    act(() => harness.ref.current?.replaceText("run the tests"));
    expect(suffix()).toBeNull();
    act(() => harness.ref.current?.replaceText(""));
    expect(suffix()).not.toBeNull();

    // Text being composed hides the placeholder before the editor reports it.
    fireEvent.compositionStart(harness.textarea());
    expect(suffix()).toBeNull();
    fireEvent.compositionEnd(harness.textarea());
    expect(suffix()).not.toBeNull();

    fireEvent.blur(harness.textarea());
    expect(suffix()).toBeNull();
  });

  it("renders the host's toolbar content, attachments and command hint around the editor", () => {
    mount({
      leftContent: <i data-testid="left" />,
      beforeVoiceContent: <i data-testid="before-voice" />,
      rightContent: <i data-testid="right" />,
      attachmentSlot: <i data-testid="tray" />,
      inputHint: <i data-testid="hint" />,
    });

    const surface = screen.getByTestId("composer-input-surface");
    for (const id of ["left", "before-voice", "right", "tray", "hint"]) {
      expect(surface.contains(screen.getByTestId(id))).toBe(true);
    }
  });

  it("offers fullscreen on a compact screen once the draft passes two lines, and exits on send", () => {
    h.compact = true;
    const editingSession = new ComposerEditingSession();
    const harness = mount({
      editingSession,
      submissionError: <p data-testid="send-error">failed</p>,
      attachmentSlot: <i data-testid="tray" />,
    });
    expect(screen.queryByRole("button", { name: "Fullscreen" })).toBeNull();
    const height = h.heightArgs as {
      getText: () => string;
      onRenderedLinesChange: (lines: number) => void;
      presentationKey: boolean;
      maxHeight: number;
    };
    expect(height.maxHeight).toBe(160);

    type(harness, "one\ntwo\nthree");
    expect(height.getText()).toBe("one\ntwo\nthree");
    act(() => height.onRenderedLinesChange(3));
    fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));

    expect(editingSession.getFullscreen()).toBe(true);
    expect(screen.getByTestId("composer-fullscreen")).toBeTruthy();
    expect(screen.getByTestId("send-error")).toBeTruthy();
    expect(screen.queryByTestId("tray")).toBeNull();
    expect((h.heightArgs as { presentationKey: boolean }).presentationKey).toBe(true);
    expect(harness.textarea().value).toBe("one\ntwo\nthree");

    fireEvent.click(sendButton());

    expect(harness.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ text: "one\ntwo\nthree" }),
    );
    expect(editingSession.getFullscreen()).toBe(false);
    expect(screen.queryByTestId("composer-fullscreen")).toBeNull();
  });

  it("keeps a disabled send button visible in fullscreen and leaves through the exit control", () => {
    h.compact = true;
    const editingSession = new ComposerEditingSession();
    editingSession.setFullscreen(true);
    mount({ editingSession });

    expect(sendButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Exit fullscreen" }));

    expect(editingSession.getFullscreen()).toBe(false);
  });

  it("leaves fullscreen when dictation starts", async () => {
    const editingSession = new ComposerEditingSession();
    editingSession.setFullscreen(true);
    const harness = mount({ editingSession });

    await act(async () => {
      harness.ref.current?.runKeyboardAction("dictation-toggle");
    });

    expect(editingSession.getFullscreen()).toBe(false);
    expect(dictation().startDictation).toHaveBeenCalledTimes(1);
  });

  it("lets a tall window give the desktop editor up to half its height", () => {
    const viewportHeight = vi
      .spyOn(document.documentElement, "clientHeight", "get")
      .mockReturnValue(1000);
    try {
      mount();
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });

      expect((h.heightArgs as { maxHeight: number }).maxHeight).toBe(500);
    } finally {
      viewportHeight.mockRestore();
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
    }
  });
});

describe("draft Markdown", () => {
  it("previews live edits and replacements while preserving the editor, selection and sent source", () => {
    const harness = mount();
    const editor = harness.textarea();
    const toggle = () => fireEvent.click(screen.getByRole("button", { name: "Markdown preview" }));
    expect(screen.queryByRole("button", { name: "Markdown preview" })).toBeNull();
    type(harness, "# 标题");
    editor.setSelectionRange(2, 4);
    toggle();
    expect(screen.getByTestId("draft-markdown").textContent).toBe("# 标题");
    expect(harness.textarea()).toBe(editor);
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([2, 4]);
    type(harness, "**重点**");
    expect(screen.getByTestId("draft-markdown").textContent).toBe("**重点**");
    act(() => harness.ref.current?.replaceText("- [ ] task"));
    expect(screen.getByTestId("draft-markdown").textContent).toBe("- [ ] task");
    toggle();
    expect(screen.queryByTestId("composer-markdown-preview")).toBeNull();
    expect(harness.textarea()).toBe(editor);
    toggle();
    fireEvent.click(sendButton());
    expect(harness.onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: "- [ ] task" }));
    expect(screen.queryByTestId("composer-markdown-preview")).toBeNull();
  });

  it("offers preview in fullscreen and closes it when clearing the draft", () => {
    const editingSession = new ComposerEditingSession();
    editingSession.setFullscreen(true);
    const harness = mount({ editingSession });
    type(harness, "## Heading");
    fireEvent.click(screen.getByRole("button", { name: "Markdown preview" }));
    expect(screen.getByTestId("draft-markdown").textContent).toBe("## Heading");
    fireEvent.click(screen.getByRole("button", { name: "Exit fullscreen" }));
    expect(screen.getByTestId("draft-markdown").textContent).toBe("## Heading");
    type(harness, "");
    type(harness, "another draft");
    expect(screen.queryByTestId("composer-markdown-preview")).toBeNull();
  });

  it("leaves terminal commands and static prompts alone", () => {
    const harness = mount({ inputMode: "terminal", value: "echo **test**" });
    expect(screen.queryByRole("button", { name: "Markdown preview" })).toBeNull();
    harness.rerender({ inputMode: "chat", readOnly: true });
    expect(screen.queryByRole("button", { name: "Markdown preview" })).toBeNull();
  });
});
