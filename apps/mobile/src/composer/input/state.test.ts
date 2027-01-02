import { describe, expect, it, vi } from "vitest";
import {
  applyDictationTranscript,
  computeCanStartDictation,
  createPromptHistoryState,
  navigatePromptHistory,
  queueComposerInput,
  rememberPrompt,
  resolveActiveSendBehavior,
  resolveComposerSurfacePresentation,
  resolveComposerSurfaceText,
  resolveGlyphRailOffset,
  resolveRetainedSelection,
  runAlternateSendAction,
  runDefaultSendAction,
  runMessageInputKeyboardAction,
  shouldPrioritizeAlternateSend,
  stopRealtimeVoice,
} from "./state";

const connected = { isConnected: true } as never;
const disconnected = { isConnected: false } as never;

function createDictationKeyboard({ startsRecording }: { startsRecording: boolean }) {
  let isRecording = false;
  const actions: string[] = [];

  return {
    actions,
    pressDictationShortcut: () =>
      runMessageInputKeyboardAction("dictation-toggle", {
        focusInput: () => undefined,
        isDictationRecording: () => isRecording,
        markTranscriptForSend: () => actions.push("send transcript"),
        startDictation: () => {
          actions.push("start");
          isRecording = startsRecording;
        },
        confirmDictation: () => {
          actions.push("confirm");
          isRecording = false;
        },
        cancelDictation: () => undefined,
        toggleRealtimeVoice: () => undefined,
        isRealtimeVoiceActive: false,
        toggleRealtimeVoiceMute: () => undefined,
      }),
  };
}

describe("composer surface presentation", () => {
  it("shows only the input when no voice overlay is active", () => {
    expect(resolveComposerSurfacePresentation(false)).toEqual({
      input: { opacity: 1, pointerEvents: "auto" },
      overlay: { opacity: 0, pointerEvents: "none" },
    });
  });

  it("shows only the voice overlay while voice UI is active", () => {
    expect(resolveComposerSurfacePresentation(true)).toEqual({
      input: { opacity: 0, pointerEvents: "none" },
      overlay: { opacity: 1, pointerEvents: "auto" },
    });
  });
});

describe("computeCanStartDictation", () => {
  it("returns false when socket is disconnected", () => {
    expect(
      computeCanStartDictation({
        client: disconnected,
        isReadyForDictation: true,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(false);
  });

  it("returns false when isReadyForDictation is explicitly false", () => {
    expect(
      computeCanStartDictation({
        client: connected,
        isReadyForDictation: false,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(false);
  });

  it("returns true when connected and ready", () => {
    expect(
      computeCanStartDictation({
        client: connected,
        isReadyForDictation: true,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(true);
  });

  it("falls back to socket connected state when isReadyForDictation is undefined", () => {
    expect(
      computeCanStartDictation({
        client: connected,
        isReadyForDictation: undefined,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(true);

    expect(
      computeCanStartDictation({
        client: disconnected,
        isReadyForDictation: undefined,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(false);
  });

  it("returns false when the input is disabled", () => {
    expect(
      computeCanStartDictation({
        client: connected,
        isReadyForDictation: true,
        disabled: true,
        dictationUnavailableMessage: null,
      }),
    ).toBe(false);
  });

  it("returns false when a dictation unavailable message is present", () => {
    expect(
      computeCanStartDictation({
        client: connected,
        isReadyForDictation: true,
        disabled: false,
        dictationUnavailableMessage: "Microphone unavailable",
      }),
    ).toBe(false);
  });

  it("returns false when client is null", () => {
    expect(
      computeCanStartDictation({
        client: null,
        isReadyForDictation: true,
        disabled: false,
        dictationUnavailableMessage: null,
      }),
    ).toBe(false);
  });
});

describe("dictation keyboard behavior", () => {
  it("starts dictation again after the previous dictation finishes", () => {
    const keyboard = createDictationKeyboard({ startsRecording: true });

    keyboard.pressDictationShortcut();
    keyboard.pressDictationShortcut();
    keyboard.pressDictationShortcut();

    expect(keyboard.actions).toEqual(["start", "send transcript", "confirm", "start"]);
  });

  it("can retry when starting dictation does not enter the recording state", () => {
    const keyboard = createDictationKeyboard({ startsRecording: false });

    keyboard.pressDictationShortcut();
    keyboard.pressDictationShortcut();

    expect(keyboard.actions).toEqual(["start", "start"]);
  });
});

describe("dictation transcript behavior", () => {
  it("publishes an auto-sent transcript to the composer before submitting it", () => {
    const actions: string[] = [];

    applyDictationTranscript("spoken prompt", {
      value: "typed context",
      defaultSendBehavior: "interrupt",
      isAgentRunning: false,
      onQueue: undefined,
      replaceText: (text) => actions.push(`replace:${text}`),
      onSubmit: (payload) => actions.push(`submit:${payload.text}`),
      attachments: [],
      cwd: "/repo",
      autoSend: true,
    });

    expect(actions).toEqual([
      "replace:typed context spoken prompt",
      "submit:typed context spoken prompt",
    ]);
  });
});

describe("queueing from the composer input", () => {
  it("leaves the typed text for the owner to clear, so a rejected message is not lost", () => {
    const actions: string[] = [];

    const didQueue = queueComposerInput({
      value: "  /btw why is this failing?  ",
      attachments: [],
      cwd: "/repo",
      onQueue: (payload) => actions.push(`queue:${payload.text}`),
      onMinimizeHeight: () => actions.push("minimize"),
      exitFullscreen: () => actions.push("exit-fullscreen"),
    });

    expect(didQueue).toBe(true);
    expect(actions).toEqual(["exit-fullscreen", "queue:/btw why is this failing?", "minimize"]);
  });

  it("does nothing without content or without a queue", () => {
    const onQueue = vi.fn();
    const base = {
      attachments: [],
      cwd: "/repo",
      onMinimizeHeight: () => undefined,
      exitFullscreen: () => undefined,
    };

    expect(queueComposerInput({ ...base, value: "   ", onQueue })).toBe(false);
    expect(queueComposerInput({ ...base, value: "hello", onQueue: undefined })).toBe(false);
    expect(onQueue).not.toHaveBeenCalled();
  });

  it("queues an auto-sent dictation without clearing the input itself", () => {
    const actions: string[] = [];

    applyDictationTranscript("spoken prompt", {
      value: "typed context",
      defaultSendBehavior: "queue",
      isAgentRunning: true,
      onQueue: (payload) => actions.push(`queue:${payload.text}`),
      replaceText: (text) => actions.push(`replace:${text}`),
      onSubmit: (payload) => actions.push(`submit:${payload.text}`),
      attachments: [],
      cwd: "/repo",
      autoSend: true,
    });

    expect(actions).toEqual([
      "replace:typed context spoken prompt",
      "queue:typed context spoken prompt",
    ]);
  });
});

describe("composer send behavior", () => {
  it("reserves modified Enter for the active turn without changing normal or multiline completion keys", () => {
    const base = { key: "Enter", submitOnEnter: true, isAgentRunning: true, hasQueue: true };
    expect(shouldPrioritizeAlternateSend({ ...base, ctrlKey: true })).toBe(true);
    expect(shouldPrioritizeAlternateSend({ ...base, metaKey: true })).toBe(true);
    expect(shouldPrioritizeAlternateSend(base)).toBe(false);
    expect(shouldPrioritizeAlternateSend({ ...base, shiftKey: true, ctrlKey: true })).toBe(false);
    expect(shouldPrioritizeAlternateSend({ ...base, ctrlKey: true, isAgentRunning: false })).toBe(
      false,
    );
    expect(shouldPrioritizeAlternateSend({ ...base, ctrlKey: true, hasQueue: false })).toBe(false);
    expect(shouldPrioritizeAlternateSend({ ...base, ctrlKey: true, submitOnEnter: false })).toBe(
      false,
    );
    expect(shouldPrioritizeAlternateSend({ ...base, ctrlKey: true, key: "Tab" })).toBe(false);
  });
  it("sends immediately when queue mode cannot advance past a permission", () => {
    expect(resolveActiveSendBehavior("queue", true)).toBe("interrupt");
    expect(resolveActiveSendBehavior("queue", false)).toBe("queue");
    expect(resolveActiveSendBehavior("steer", true)).toBe("steer");
  });

  function actions() {
    const calls: string[] = [];
    return {
      calls,
      handleSendMessage: () => calls.push("send"),
      handleQueueMessage: () => calls.push("queue"),
      onQueue: () => undefined,
    };
  }

  it("uses Enter to interrupt and Mod+Enter to queue when interrupt is selected", () => {
    const defaultAction = actions();
    runDefaultSendAction({
      defaultSendBehavior: "interrupt",
      isAgentRunning: true,
      onQueue: defaultAction.onQueue,
      handleSendMessage: defaultAction.handleSendMessage,
      handleQueueMessage: defaultAction.handleQueueMessage,
    });

    const alternateAction = actions();
    runAlternateSendAction({
      defaultSendBehavior: "interrupt",
      isAgentRunning: true,
      onQueue: alternateAction.onQueue,
      handleSendMessage: alternateAction.handleSendMessage,
      handleQueueMessage: alternateAction.handleQueueMessage,
    });

    expect(defaultAction.calls).toEqual(["send"]);
    expect(alternateAction.calls).toEqual(["queue"]);
  });

  it("uses Enter to steer and Mod+Enter to queue when steer is selected", () => {
    const defaultAction = actions();
    runDefaultSendAction({
      defaultSendBehavior: "steer",
      isAgentRunning: true,
      onQueue: defaultAction.onQueue,
      handleSendMessage: defaultAction.handleSendMessage,
      handleQueueMessage: defaultAction.handleQueueMessage,
    });

    const alternateAction = actions();
    runAlternateSendAction({
      defaultSendBehavior: "steer",
      isAgentRunning: true,
      onQueue: alternateAction.onQueue,
      handleSendMessage: alternateAction.handleSendMessage,
      handleQueueMessage: alternateAction.handleQueueMessage,
    });

    expect(defaultAction.calls).toEqual(["send"]);
    expect(alternateAction.calls).toEqual(["queue"]);
  });

  it("uses Enter to queue and Mod+Enter to submit when queue is selected", () => {
    const defaultAction = actions();
    runDefaultSendAction({
      defaultSendBehavior: "queue",
      isAgentRunning: true,
      onQueue: defaultAction.onQueue,
      handleSendMessage: defaultAction.handleSendMessage,
      handleQueueMessage: defaultAction.handleQueueMessage,
    });

    const alternateAction = actions();
    runAlternateSendAction({
      defaultSendBehavior: "queue",
      isAgentRunning: true,
      onQueue: alternateAction.onQueue,
      handleSendMessage: alternateAction.handleSendMessage,
      handleQueueMessage: alternateAction.handleQueueMessage,
    });

    expect(defaultAction.calls).toEqual(["queue"]);
    expect(alternateAction.calls).toEqual(["send"]);
  });
});

describe("prompt history", () => {
  it("returns the newest prompt first and restores the current draft when moving down", () => {
    const history = createPromptHistoryState();
    rememberPrompt(history, "first prompt");
    rememberPrompt(history, "second prompt");

    expect(navigatePromptHistory(history, "up", "draft")).toBe("second prompt");
    expect(navigatePromptHistory(history, "up", "second prompt")).toBe("first prompt");
    expect(navigatePromptHistory(history, "down", "first prompt")).toBe("second prompt");
    expect(navigatePromptHistory(history, "down", "second prompt")).toBe("draft");
  });

  it("ignores blank prompts and consecutive duplicates", () => {
    const history = createPromptHistoryState();
    rememberPrompt(history, "  ");
    rememberPrompt(history, "same prompt");
    rememberPrompt(history, "same prompt");

    expect(history.entries).toEqual(["same prompt"]);
    expect(navigatePromptHistory(history, "up", "")).toBe("same prompt");
  });

  it("walks the conversation's prompts when this editor has sent nothing", () => {
    const history = createPromptHistoryState();
    const conversation = ["first prompt", "  second prompt  ", " "];

    expect(navigatePromptHistory(history, "up", "draft", conversation)).toBe("second prompt");
    expect(navigatePromptHistory(history, "up", "second prompt", conversation)).toBe(
      "first prompt",
    );
    expect(navigatePromptHistory(history, "up", "first prompt", conversation)).toBe("first prompt");
    expect(navigatePromptHistory(history, "down", "first prompt", conversation)).toBe(
      "second prompt",
    );
    expect(navigatePromptHistory(history, "down", "second prompt", conversation)).toBe("draft");
  });

  it("lists a prompt once when the conversation already shows what this editor sent", () => {
    const history = createPromptHistoryState();
    rememberPrompt(history, "second prompt");

    const conversation = ["first prompt", "second prompt"];
    expect(navigatePromptHistory(history, "up", "", conversation)).toBe("second prompt");
    expect(navigatePromptHistory(history, "up", "", conversation)).toBe("first prompt");
  });

  it("keeps a prompt the conversation does not show in the order it was sent", () => {
    const history = createPromptHistoryState();
    rememberPrompt(history, "first prompt");
    rememberPrompt(history, "/local command");
    rememberPrompt(history, "second prompt");
    rememberPrompt(history, "queued prompt");

    const conversation = ["older prompt", "first prompt", "second prompt"];
    const walked = [
      navigatePromptHistory(history, "up", "", conversation),
      navigatePromptHistory(history, "up", "", conversation),
      navigatePromptHistory(history, "up", "", conversation),
      navigatePromptHistory(history, "up", "", conversation),
      navigatePromptHistory(history, "up", "", conversation),
    ];
    expect(walked).toEqual([
      "queued prompt",
      "second prompt",
      "/local command",
      "first prompt",
      "older prompt",
    ]);
  });

  it("keeps walking the same list while the conversation grows", () => {
    const history = createPromptHistoryState();

    expect(navigatePromptHistory(history, "up", "", ["first prompt", "second prompt"])).toBe(
      "second prompt",
    );
    expect(
      navigatePromptHistory(history, "up", "", ["first prompt", "second prompt", "third prompt"]),
    ).toBe("first prompt");
  });
});

describe("stopRealtimeVoice", () => {
  it("keeps voice mode active when the running agent refuses cancellation", async () => {
    const cancellationError = new Error("active run cancellation was not acknowledged");
    const cancelAgent = vi.fn().mockRejectedValue(cancellationError);
    const stopVoice = vi.fn().mockResolvedValue(undefined);

    await expect(
      stopRealtimeVoice({
        voice: { stopVoice },
        isRealtimeVoiceForCurrentAgent: true,
        isAgentRunning: true,
        client: { cancelAgent },
        voiceAgentId: "agent-1",
      }),
    ).rejects.toBe(cancellationError);

    expect(stopVoice).not.toHaveBeenCalled();
  });

  it("stops voice mode after the running agent acknowledges cancellation", async () => {
    const calls: string[] = [];

    await stopRealtimeVoice({
      voice: {
        stopVoice: async () => {
          calls.push("stop voice");
        },
      },
      isRealtimeVoiceForCurrentAgent: true,
      isAgentRunning: true,
      client: {
        cancelAgent: async () => {
          calls.push("cancel agent");
        },
      },
      voiceAgentId: "agent-1",
    });

    expect(calls).toEqual(["cancel agent", "stop voice"]);
  });
});

describe("composer surface text", () => {
  it("measures a new nonempty replacement before it reaches the editing handle", () => {
    const replacement = { kind: "replace" as const, key: "draft:2", text: "First\nSecond\nThird" };
    expect(resolveComposerSurfaceText("Short draft", replacement, "draft:1")).toBe(
      replacement.text,
    );
  });

  it("keeps live typing once the replacement is applied", () => {
    const replacement = { kind: "replace" as const, key: "draft:2", text: "First\nSecond\nThird" };
    expect(resolveComposerSurfaceText("Edited live draft", replacement, "draft:2")).toBe(
      "Edited live draft",
    );
  });

  it("keeps the live buffer when the initial publication is already applied", () => {
    const replacement = { kind: "initial" as const, key: "draft:0", text: "Stale publication" };
    expect(resolveComposerSurfaceText("Live edited draft", replacement, "draft:0")).toBe(
      "Live edited draft",
    );
  });
});

describe("retained selection", () => {
  it("keeps a caret that fits and clamps one that no longer does", () => {
    expect(resolveRetainedSelection({ start: 4, end: 17 }, 40)).toEqual({ start: 4, end: 17 });
    expect(resolveRetainedSelection({ start: 4, end: 17 }, 10)).toEqual({ start: 4, end: 10 });
    expect(resolveRetainedSelection({ start: 12, end: 17 }, 10)).toEqual({ start: 10, end: 10 });
    expect(resolveRetainedSelection({ start: -1, end: 3 }, 10)).toEqual({ start: 0, end: 3 });
  });
});

describe("fullscreen glyph rail", () => {
  it("nudges 16px fullscreen glyphs onto the Send arrow's ink edge", () => {
    expect(
      resolveGlyphRailOffset({ controlSize: 28, sendIconSize: 16, glyphIconSize: 16 }),
    ).toBeCloseTo(4 / 3);
    expect(
      resolveGlyphRailOffset({ controlSize: 28, sendIconSize: 20, glyphIconSize: 16 }),
    ).toBeCloseTo(1 / 6);
  });
});

describe("composer state edges", () => {
  it("keeps only the newest fifty prompts", () => {
    const history = createPromptHistoryState();
    for (let index = 0; index < 51; index += 1) rememberPrompt(history, `prompt ${index}`);

    expect(history.entries).toHaveLength(50);
    expect(history.entries[0]).toBe("prompt 1");
    expect(history.entries.at(-1)).toBe("prompt 50");
  });

  it("ignores an empty dictation transcript", () => {
    const replaceText = vi.fn();
    const onSubmit = vi.fn();

    applyDictationTranscript("", {
      value: "typed",
      defaultSendBehavior: "interrupt",
      isAgentRunning: false,
      onQueue: undefined,
      onSubmit,
      replaceText,
      attachments: [],
      cwd: "/repo",
      autoSend: true,
    });

    expect(replaceText).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("does not handle keyboard actions it does not know", () => {
    const toggleRealtimeVoiceMute = vi.fn();
    const actions = {
      focusInput: vi.fn(),
      isDictationRecording: () => false,
      markTranscriptForSend: vi.fn(),
      startDictation: vi.fn(),
      confirmDictation: vi.fn(),
      cancelDictation: vi.fn(),
      toggleRealtimeVoice: vi.fn(),
      isRealtimeVoiceActive: false,
      toggleRealtimeVoiceMute,
    };

    expect(runMessageInputKeyboardAction("unknown-action" as never, actions)).toBe(false);
  });

  // The default key is a bare Space. Claiming it without a voice session to mute would keep
  // Space from every focused button, checkbox and radio in the pane.
  it("claims the mute shortcut only while realtime voice is active", () => {
    const toggleRealtimeVoiceMute = vi.fn();
    const actions = (isRealtimeVoiceActive: boolean) => ({
      focusInput: vi.fn(),
      isDictationRecording: () => false,
      markTranscriptForSend: vi.fn(),
      startDictation: vi.fn(),
      confirmDictation: vi.fn(),
      cancelDictation: vi.fn(),
      toggleRealtimeVoice: vi.fn(),
      isRealtimeVoiceActive,
      toggleRealtimeVoiceMute,
    });

    expect(runMessageInputKeyboardAction("voice-mute-toggle", actions(false))).toBe(false);
    expect(toggleRealtimeVoiceMute).not.toHaveBeenCalled();
    expect(runMessageInputKeyboardAction("voice-mute-toggle", actions(true))).toBe(true);
    expect(toggleRealtimeVoiceMute).toHaveBeenCalledOnce();
  });

  it("stops nothing when realtime voice belongs to another agent", async () => {
    const stopVoice = vi.fn(async () => undefined);

    await stopRealtimeVoice({
      voice: { stopVoice },
      isRealtimeVoiceForCurrentAgent: false,
      isAgentRunning: true,
      client: null,
      voiceAgentId: undefined,
    });

    expect(stopVoice).not.toHaveBeenCalled();
  });

  it("refuses to stop a running voice agent while the host is unavailable", async () => {
    const stopVoice = vi.fn(async () => undefined);

    await expect(
      stopRealtimeVoice({
        voice: { stopVoice },
        isRealtimeVoiceForCurrentAgent: true,
        isAgentRunning: true,
        client: null,
        voiceAgentId: "agent-1",
      }),
    ).rejects.toThrow("Cannot stop the running voice agent while the host is unavailable");
    expect(stopVoice).not.toHaveBeenCalled();
  });

  it("falls back steer to queue when supportsSteer is false without overriding permission interrupt", () => {
    expect(resolveActiveSendBehavior("steer", false, { supportsSteer: false })).toBe("queue");
    expect(resolveActiveSendBehavior("steer", false, { supportsSteer: true })).toBe("steer");
    expect(resolveActiveSendBehavior("steer", false)).toBe("steer");
    expect(resolveActiveSendBehavior("queue", true, { supportsSteer: false })).toBe("interrupt");
    expect(resolveActiveSendBehavior("interrupt", false, { supportsSteer: false })).toBe(
      "interrupt",
    );
  });
});
