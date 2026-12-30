import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { ActiveTurnBehavior } from "@ait/protocol/messages";
import type { MessagePayload, TextReplacement } from "@/composer/types";
import type { MessageInputKeyboardActionKind } from "@/keyboard/actions";

const PROMPT_HISTORY_LIMIT = 50;

/** Modified Enter belongs to the active-turn alternate action before autocomplete sees it. */
export function shouldPrioritizeAlternateSend(input: {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  submitOnEnter: boolean;
  isAgentRunning: boolean;
  hasQueue: boolean;
}): boolean {
  return (
    input.key === "Enter" &&
    input.submitOnEnter &&
    !input.shiftKey &&
    Boolean(input.ctrlKey || input.metaKey) &&
    input.isAgentRunning &&
    input.hasQueue
  );
}

export interface PromptHistoryState {
  /** Prompts this editor sent since it mounted, oldest first. */
  entries: string[];
  /** The prompts being walked. Fixed when a walk starts, so a growing conversation does not shift it. */
  recalled: string[];
  cursor: number;
  draft: string;
}

export function createPromptHistoryState(): PromptHistoryState {
  return { entries: [], recalled: [], cursor: -1, draft: "" };
}

export function resetPromptHistoryNavigation(state: PromptHistoryState): void {
  state.recalled = [];
  state.cursor = -1;
  state.draft = "";
}

export function rememberPrompt(state: PromptHistoryState, prompt: string): void {
  const normalized = prompt.trim();
  if (!normalized) return;

  if (state.entries[state.entries.length - 1] !== normalized) {
    state.entries.push(normalized);
    if (state.entries.length > PROMPT_HISTORY_LIMIT) {
      state.entries.shift();
    }
  }
  resetPromptHistoryNavigation(state);
}

/**
 * The conversation's prompts, oldest first, with the prompts this editor sent that the
 * conversation does not show (a queued message, a client command) placed where they were sent.
 */
function resolveRecallablePrompts(
  conversationPrompts: readonly string[],
  sentPrompts: readonly string[],
): string[] {
  const merged = conversationPrompts.map((prompt) => prompt.trim()).filter(Boolean);
  // Newest first: each sent prompt found in the conversation bounds where older ones may go.
  let boundary = merged.length;
  for (let index = sentPrompts.length - 1; index >= 0; index -= 1) {
    const prompt = sentPrompts[index];
    const found = boundary > 0 ? merged.lastIndexOf(prompt, boundary - 1) : -1;
    if (found === -1) {
      merged.splice(boundary, 0, prompt);
    } else {
      boundary = found;
    }
  }
  return merged.filter((prompt, index) => prompt !== merged[index - 1]);
}

export function navigatePromptHistory(
  state: PromptHistoryState,
  direction: "up" | "down",
  currentText: string,
  conversationPrompts: readonly string[] = [],
): string | null {
  if (direction === "up") {
    if (state.cursor === -1) {
      const recalled = resolveRecallablePrompts(conversationPrompts, state.entries);
      if (recalled.length === 0) return null;
      state.recalled = recalled;
      state.draft = currentText;
      state.cursor = recalled.length - 1;
    } else if (state.cursor > 0) {
      state.cursor -= 1;
    }
    return state.recalled[state.cursor] ?? null;
  }

  if (state.cursor === -1) return null;
  if (state.cursor < state.recalled.length - 1) {
    state.cursor += 1;
    return state.recalled[state.cursor] ?? null;
  }

  const draft = state.draft;
  resetPromptHistoryNavigation(state);
  return draft;
}

export type SendBehavior = ActiveTurnBehavior | "queue";

export function resolveActiveSendBehavior(
  sendBehavior: SendBehavior,
  hasPendingPermission: boolean,
  options?: { supportsSteer?: boolean },
): SendBehavior {
  if (sendBehavior === "queue" && hasPendingPermission) return "interrupt";
  if (sendBehavior === "steer" && options?.supportsSteer === false) return "queue";
  return sendBehavior;
}

interface ComposerSurfaceState {
  opacity: 0 | 1;
  pointerEvents: "auto" | "none";
}

export interface ComposerSurfacePresentation {
  input: ComposerSurfaceState;
  overlay: ComposerSurfaceState;
}

const INPUT_PRESENTATION: ComposerSurfacePresentation = {
  input: { opacity: 1, pointerEvents: "auto" },
  overlay: { opacity: 0, pointerEvents: "none" },
};

const OVERLAY_PRESENTATION: ComposerSurfacePresentation = {
  input: { opacity: 0, pointerEvents: "none" },
  overlay: { opacity: 1, pointerEvents: "auto" },
};

export function resolveComposerSurfacePresentation(
  showOverlay: boolean,
): ComposerSurfacePresentation {
  return showOverlay ? OVERLAY_PRESENTATION : INPUT_PRESENTATION;
}

interface StopRealtimeVoiceContext {
  voice: { stopVoice: () => Promise<unknown> } | null | undefined;
  isRealtimeVoiceForCurrentAgent: boolean;
  isAgentRunning: boolean;
  client: { cancelAgent: (agentId: string) => Promise<unknown> } | null;
  voiceAgentId: string | undefined;
}

interface SendActionContext {
  defaultSendBehavior: SendBehavior;
  isAgentRunning: boolean;
  onQueue: ((payload: MessagePayload) => void) | undefined;
  handleSendMessage: () => void;
  handleQueueMessage: () => void;
}

interface DictationTranscriptContext {
  value: string;
  defaultSendBehavior: SendBehavior;
  isAgentRunning: boolean;
  onQueue: ((payload: MessagePayload) => void) | undefined;
  onSubmit: (payload: MessagePayload) => void;
  replaceText: (text: string) => void;
  attachments: MessagePayload["attachments"];
  cwd: string;
  autoSend: boolean;
}

interface QueueComposerInputContext {
  value: string;
  attachments: MessagePayload["attachments"];
  cwd: string;
  onQueue: ((payload: MessagePayload) => void) | undefined;
  onMinimizeHeight: () => void;
  exitFullscreen: () => void;
}

/**
 * Hands the typed message to the owner's queue. The owner clears the input once it has accepted
 * the message; clearing here as well would wipe a draft it turned down, such as `/btw` typed
 * while attachments are present.
 */
export function queueComposerInput(ctx: QueueComposerInputContext): boolean {
  if (!ctx.onQueue) return false;
  const trimmed = ctx.value.trim();
  if (!trimmed && ctx.attachments.length === 0) return false;
  ctx.exitFullscreen();
  ctx.onQueue({ text: trimmed, attachments: ctx.attachments, cwd: ctx.cwd });
  ctx.onMinimizeHeight();
  return true;
}

export function applyDictationTranscript(text: string, ctx: DictationTranscriptContext): void {
  if (!text) return;
  const shouldPad = ctx.value.length > 0 && !/\s$/.test(ctx.value);
  const nextValue = `${ctx.value}${shouldPad ? " " : ""}${text}`;

  if (!ctx.autoSend) {
    ctx.replaceText(nextValue);
    return;
  }

  ctx.replaceText(nextValue);

  if (ctx.defaultSendBehavior === "queue" && ctx.isAgentRunning && ctx.onQueue) {
    // The owner clears the input once it has accepted the message; see `queueComposerInput`.
    ctx.onQueue({ text: nextValue, attachments: ctx.attachments, cwd: ctx.cwd });
    return;
  }

  ctx.onSubmit({
    text: nextValue,
    attachments: ctx.attachments,
    cwd: ctx.cwd,
    forceSend: ctx.isAgentRunning || undefined,
  });
}

interface MessageInputKeyboardActions {
  focusInput: () => void;
  isDictationRecording: () => boolean;
  markTranscriptForSend: () => void;
  confirmDictation: () => void | Promise<void>;
  cancelDictation: () => void | Promise<void>;
  startDictation: () => void | Promise<void>;
  toggleRealtimeVoice: () => void;
  isRealtimeVoiceActive: boolean;
  toggleRealtimeVoiceMute: () => void;
}

export function computeCanStartDictation(input: {
  client: DaemonClient | null;
  isReadyForDictation: boolean | undefined;
  disabled: boolean;
  dictationUnavailableMessage: string | null | undefined;
}): boolean {
  const socketConnected = input.client?.isConnected ?? false;
  const readyForDictation = input.isReadyForDictation ?? socketConnected;
  return (
    socketConnected && readyForDictation && !input.disabled && !input.dictationUnavailableMessage
  );
}

export function runDefaultSendAction(ctx: SendActionContext): void {
  if (ctx.defaultSendBehavior === "queue" && ctx.isAgentRunning && ctx.onQueue) {
    ctx.handleQueueMessage();
    return;
  }
  ctx.handleSendMessage();
}

export function runAlternateSendAction(ctx: SendActionContext): void {
  if (ctx.defaultSendBehavior === "queue") {
    ctx.handleSendMessage();
    return;
  }
  if (ctx.isAgentRunning && ctx.onQueue) {
    ctx.handleQueueMessage();
  }
}

export function runMessageInputKeyboardAction(
  action: MessageInputKeyboardActionKind,
  actions: MessageInputKeyboardActions,
): boolean {
  if (action === "focus") {
    actions.focusInput();
    return true;
  }
  if (action === "send" || action === "dictation-confirm") {
    if (actions.isDictationRecording()) {
      actions.markTranscriptForSend();
      void actions.confirmDictation();
      return true;
    }
    return false;
  }
  if (action === "voice-toggle") {
    actions.toggleRealtimeVoice();
    return true;
  }
  if (action === "voice-mute-toggle") {
    // Bound to a bare Space by default: without a voice session the key belongs to whatever
    // has focus, so it is not claimed.
    if (!actions.isRealtimeVoiceActive) {
      return false;
    }
    actions.toggleRealtimeVoiceMute();
    return true;
  }
  if (action === "dictation-cancel") {
    if (actions.isDictationRecording()) {
      void actions.cancelDictation();
      return true;
    }
    return false;
  }
  if (action === "dictation-toggle") {
    if (actions.isDictationRecording()) {
      actions.markTranscriptForSend();
      void actions.confirmDictation();
    } else {
      void actions.startDictation();
    }
    return true;
  }
  return false;
}

export async function stopRealtimeVoice(ctx: StopRealtimeVoiceContext): Promise<void> {
  if (!ctx.voice || !ctx.isRealtimeVoiceForCurrentAgent) return;

  if (ctx.isAgentRunning) {
    if (!ctx.client || !ctx.voiceAgentId) {
      throw new Error("Cannot stop the running voice agent while the host is unavailable");
    }
    await ctx.client.cancelAgent(ctx.voiceAgentId);
  }

  await ctx.voice.stopVoice();
}

/**
 * Offset that aligns a glyph's visible ink with the Send arrow's ink when both sit in
 * equal controls on the same right rail. In Lucide's 24px viewBox ArrowUp ends at
 * x19 while Maximize2/Minimize2 end at x21, so equal boxes leave the fullscreen
 * glyphs visibly past the arrow.
 */
export function resolveGlyphRailOffset(input: {
  controlSize: number;
  sendIconSize: number;
  glyphIconSize: number;
}): number {
  const arrowInkInset =
    (input.controlSize - input.sendIconSize) / 2 + (5 * input.sendIconSize) / 24;
  const glyphInkInset =
    (input.controlSize - input.glyphIconSize) / 2 + (3 * input.glyphIconSize) / 24;
  return arrowInkInset - glyphInkInset;
}

export function resolveComposerSurfaceText(
  liveText: string,
  replacement: TextReplacement,
  appliedReplacementKey: string,
): string {
  return replacement.key === appliedReplacementKey ? liveText : replacement.text;
}

/** A retained caret must fit the text the remounted editor shows. */
export function resolveRetainedSelection(
  retained: { start: number; end: number },
  textLength: number,
): { start: number; end: number } {
  const end = Math.min(Math.max(retained.end, 0), textLength);
  const start = Math.min(Math.max(retained.start, 0), end);
  return { start, end };
}
