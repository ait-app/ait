// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentCapabilityFlags, ToolCallDetail } from "@ait/protocol/agent-types";
import type { AgentAttachment } from "@ait/protocol/messages";
import { i18n } from "@/i18n/i18next";
import type { UserMessageImageAttachment } from "@/types/stream";
import { formatMessageTimestamp } from "@/utils/time";
import {
  AssistantMessage,
  AssistantTurnFooter,
  CompactionMarker,
  ExpandableBadge,
  LiveElapsed,
  MessageOuterSpacingProvider,
  Notification,
  SpeakMessage,
  TodoListCard,
  ToolCall,
  UserMessage,
} from "./message";

const mocks = vi.hoisted(() => ({
  isCompact: false,
  renderProfile: false,
  rewindAgent: vi.fn(async (_input: { mode: string; rewoundText: string }) => undefined),
  rewindInput: null as unknown,
  rewindPending: false,
  writeClipboard: vi.fn(async (_markdown: string, _environment: unknown) => undefined),
  openToolCall: vi.fn(),
  setAssistantMessageHeight: vi.fn(),
}));

// The shared icon stub does not list every icon this file imports; add them, as markers, so the
// icon a row shows can be asserted.
vi.mock("lucide-react-native", async (importOriginal) => {
  const icon = (name: string) => {
    const Icon = ({ color }: { color?: string }) => <span data-icon={name} data-color={color} />;
    Icon.displayName = name;
    return Icon;
  };
  return {
    ...(await importOriginal<typeof import("lucide-react-native")>()),
    Check: icon("Check"),
    CheckSquare: icon("CheckSquare"),
    Copy: icon("Copy"),
    FileSymlink: icon("FileSymlink"),
    MessageSquareCode: icon("MessageSquareCode"),
    MicVocal: icon("MicVocal"),
    Scissors: icon("Scissors"),
    Sparkles: icon("Sparkles"),
    TriangleAlertIcon: icon("TriangleAlertIcon"),
  };
});
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => mocks.isCompact,
}));
vi.mock("@/utils/render-profiler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/render-profiler")>()),
  isRenderProfileEnabled: () => mocks.renderProfile,
}));
vi.mock("@/utils/assistant-message-height-estimate", () => ({
  setAssistantMessageHeight: mocks.setAssistantMessageHeight,
}));
vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({
    text,
    streaming,
    workspaceRoot,
    serverId,
  }: {
    text: string;
    streaming?: boolean;
    workspaceRoot?: string;
    serverId?: string;
  }) => (
    <div
      data-testid="markdown"
      data-streaming={String(Boolean(streaming))}
      data-workspace-root={workspaceRoot}
      data-server-id={serverId}
    >
      {text}
    </div>
  ),
}));
vi.mock("@/components/rewind/use-rewind-agent-mutation", () => ({
  useRewindAgentMutation: (input: unknown) => {
    mocks.rewindInput = input;
    return { rewindAgent: mocks.rewindAgent, isPending: mocks.rewindPending };
  },
}));
vi.mock("@/components/rewind/rewind-menu", () => ({
  RewindMenu: ({
    isPending,
    rewoundText,
    onRewind,
  }: {
    isPending: boolean;
    rewoundText: string;
    onRewind: (input: { mode: string; rewoundText: string }) => void;
  }) => (
    <button
      type="button"
      data-testid="rewind-menu"
      disabled={isPending}
      onClick={() => onRewind({ mode: "conversation", rewoundText })}
    >
      Rewind
    </button>
  ),
}));
vi.mock("@/components/assistant-fork-menu", () => ({
  AssistantForkMenu: ({ onFork }: { onFork: (target: "tab" | "workspace") => void }) => (
    <button type="button" data-testid="fork-menu" onClick={() => onFork("workspace")}>
      Fork
    </button>
  ),
}));
vi.mock("@/components/attachment-lightbox", () => ({
  AttachmentLightbox: ({
    source,
    onClose,
  }: {
    source: { type: string; metadata: { id: string } } | null;
    onClose: () => void;
  }) =>
    source ? (
      <div data-testid="lightbox" data-image-id={source.metadata.id}>
        <button type="button" onClick={onClose}>
          Close lightbox
        </button>
      </div>
    ) : null,
}));
vi.mock("@/attachments/use-attachment-preview-url", () => ({
  useAttachmentPreviewUrl: (metadata: { id: string }) => `blob:preview/${metadata.id}`,
}));
vi.mock("./user-message-remote-image", () => ({
  UserMessageRemoteImage: ({
    source,
    occurrenceKey,
    serverId,
  }: {
    source: string;
    occurrenceKey: string;
    serverId?: string;
  }) => (
    <div
      data-testid="remote-image"
      data-source={source}
      data-occurrence-key={occurrenceKey}
      data-server-id={serverId}
    />
  ),
}));
vi.mock("./tool-call-details", () => ({
  ToolCallDetailsContent: ({
    toolName,
    detail,
    errorText,
    maxHeight,
    showLoadingSkeleton,
  }: {
    toolName: string;
    detail?: ToolCallDetail;
    errorText?: string;
    maxHeight?: number;
    showLoadingSkeleton?: boolean;
  }) => (
    <pre
      data-testid="tool-detail"
      data-tool-name={toolName}
      data-error-text={errorText}
      data-max-height={maxHeight}
      data-loading={String(Boolean(showLoadingSkeleton))}
    >
      {JSON.stringify(detail)}
    </pre>
  ),
}));
vi.mock("./tool-call-sheet", () => ({
  useToolCallSheet: () => ({ openToolCall: mocks.openToolCall }),
}));
vi.mock("@/utils/rich-clipboard", () => ({
  writeMarkdownToRichClipboard: mocks.writeClipboard,
}));
vi.mock("@/utils/rich-clipboard-default-environment", () => ({
  getDefaultMarkdownClipboardEnvironment: () => "default-clipboard-environment",
}));

const TIMESTAMP = new Date(2026, 3, 30, 10, 5, 0).getTime();

const capabilities: AgentCapabilityFlags = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: true,
};

function image(id: string): UserMessageImageAttachment {
  return {
    id,
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: `key-${id}`,
    createdAt: TIMESTAMP,
  };
}

/** Reports a layout box to the element the way the browser's resize observer would. */
async function reportLayout(element: Element, box: { left: number; width: number }) {
  Object.defineProperty(element, "offsetLeft", { configurable: true, value: box.left });
  Object.defineProperty(element, "offsetWidth", { configurable: true, value: box.width });
  Object.defineProperty(element, "offsetHeight", { configurable: true, value: 20 });
  await act(async () => {
    resizeObservers.forEach((observer) => observer.notify(element));
    await vi.dynamicImportSettled();
  });
}

interface FakeResizeObserver {
  notify: (element: Element) => void;
}
const resizeObservers = vi.hoisted(() => [] as Array<{ notify: (element: Element) => void }>);

vi.hoisted(() => {
  class ResizeObserverDouble implements FakeResizeObserver {
    private readonly targets = new Set<Element>();
    constructor(private readonly callback: (entries: Array<{ target: Element }>) => void) {
      resizeObservers.push(this);
    }
    observe(target: Element) {
      this.targets.add(target);
    }
    unobserve(target: Element) {
      this.targets.delete(target);
    }
    disconnect() {
      this.targets.clear();
    }
    notify(element: Element) {
      if (this.targets.has(element)) this.callback([{ target: element }]);
    }
  }
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: ResizeObserverDouble,
  });
});

beforeEach(async () => {
  vi.stubGlobal("React", React);
  mocks.isCompact = false;
  mocks.renderProfile = false;
  mocks.rewindPending = false;
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("UserMessage", () => {
  it("renders searchable Markdown around collapsed context and copies the source", async () => {
    const source = "# Header\n<system-reminder>hidden</system-reminder>\n**body**";
    render(<UserMessage message={source} timestamp={TIMESTAMP} />);
    const prose = screen.getAllByTestId("markdown");
    expect(prose.map((node) => node.textContent)).toEqual(["# Header", "**body**"]);
    expect(prose.every((node) => node.closest('[data-message-text="true"]'))).toBe(true);
    expect(screen.queryByText("hidden")).toBeNull();
    fireEvent.click(screen.getByTestId("user-message-tag-toggle"));
    expect(screen.getByTestId("user-message-tag-body").textContent).toBe("hidden");
    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    await waitFor(() =>
      expect(mocks.writeClipboard).toHaveBeenCalledWith(source, "default-clipboard-environment"),
    );
  });

  it("keeps a bare URL in an ordinary prompt as a link chip", () => {
    render(<UserMessage message="read https://a.io/b" timestamp={TIMESTAMP} />);
    expect(screen.queryByTestId("markdown")).toBeNull();
    expect(screen.getByRole("link", { name: "https://a.io/b" })).toBeTruthy();
  });

  it("shows the text with its timestamp once the pointer is over the message", () => {
    render(<UserMessage message="Ship it" timestamp={TIMESTAMP} />);

    const row = screen.getByTestId("user-message-trailing-row");
    expect(screen.getByText("Ship it")).toBeTruthy();
    expect(screen.getByTestId("user-message").getAttribute("aria-busy")).toBe("false");
    expect(row.style.opacity).toBe("0");

    fireEvent.pointerEnter(row.parentElement as HTMLElement);
    expect(row.style.opacity).toBe("1");
    expect(screen.getByTestId("user-message-timestamp").textContent).toBe(
      formatMessageTimestamp(new Date(TIMESTAMP)),
    );

    fireEvent.pointerLeave(row.parentElement as HTMLElement);
    expect(row.style.opacity).toBe("0");
  });

  it("keeps the actions visible on a compact layout and hidden while the message is pending", () => {
    mocks.isCompact = true;
    const view = render(<UserMessage message="Ship it" timestamp={TIMESTAMP} />);
    expect(screen.getByTestId("user-message-trailing-row").style.opacity).toBe("1");

    view.rerender(<UserMessage message="Ship it" timestamp={TIMESTAMP} isPending />);
    expect(screen.getByTestId("user-message").getAttribute("aria-busy")).toBe("true");
    expect(screen.getByTestId("user-message-trailing-row").style.opacity).toBe("0");
  });

  it("copies the message text and confirms it until the confirmation times out", async () => {
    vi.useFakeTimers();
    render(<UserMessage message="Ship it" timestamp={TIMESTAMP} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.writeClipboard).toHaveBeenCalledWith("Ship it", "default-clipboard-environment");
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1500); // virtual time
    });
    expect(screen.getByRole("button", { name: "Copy message" })).toBeTruthy();
  });

  it("restarts the copied confirmation when the message is copied again", async () => {
    vi.useFakeTimers();
    render(<UserMessage message="Ship it" timestamp={TIMESTAMP} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(1000); // virtual time
    });
    fireEvent.click(screen.getByRole("button", { name: "Copied" }));
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(1000); // virtual time
    });

    expect(mocks.writeClipboard).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(500); // virtual time
    });
    expect(screen.getByRole("button", { name: "Copy message" })).toBeTruthy();
  });

  it("offers rewind only for a persisted message of an agent with known capabilities", () => {
    const view = render(
      <UserMessage message="Ship it" timestamp={TIMESTAMP} capabilities={capabilities} />,
    );
    expect(screen.queryByTestId("rewind-menu")).toBeNull();

    view.rerender(
      <UserMessage
        serverId="server-1"
        agentId="agent-1"
        messageId="message-1"
        message="Ship it"
        timestamp={TIMESTAMP}
        capabilities={capabilities}
      />,
    );
    expect(mocks.rewindInput).toMatchObject({
      serverId: "server-1",
      agentId: "agent-1",
      messageId: "message-1",
    });

    fireEvent.click(screen.getByTestId("rewind-menu"));
    expect(mocks.rewindAgent).toHaveBeenCalledWith({
      mode: "conversation",
      rewoundText: "Ship it",
    });
  });

  it("disables rewind while a rewind is already running", () => {
    mocks.rewindPending = true;
    render(
      <UserMessage
        messageId="message-1"
        message="Ship it"
        timestamp={TIMESTAMP}
        capabilities={capabilities}
      />,
    );
    expect((screen.getByTestId("rewind-menu") as HTMLButtonElement).disabled).toBe(true);
  });

  it("opens an attached image in the lightbox and closes it again", () => {
    render(
      <UserMessage message="" images={[image("img-1"), image("img-2")]} timestamp={TIMESTAMP} />,
    );

    const pills = screen.getAllByRole("button", { name: "Open image attachment" });
    expect(pills).toHaveLength(2);
    expect(screen.queryByTestId("lightbox")).toBeNull();
    // An image-only message has no text row to copy or time-stamp.
    expect(screen.queryByTestId("user-message-trailing-row")).toBeNull();

    fireEvent.click(pills[1]);
    expect(screen.getByTestId("lightbox").getAttribute("data-image-id")).toBe("img-2");

    fireEvent.click(screen.getByText("Close lightbox"));
    expect(screen.queryByTestId("lightbox")).toBeNull();
  });

  it("falls back to remote image sources only when no local image metadata exists", () => {
    const view = render(
      <UserMessage
        serverId="server-1"
        messageId="message-1"
        message="look"
        imageSources={["/tmp/a.png", "/tmp/a.png"]}
        timestamp={TIMESTAMP}
      />,
    );
    expect(
      screen.getAllByTestId("remote-image").map((node) => node.getAttribute("data-occurrence-key")),
    ).toEqual(["user:message-1:0", "user:message-1:1"]);
    expect(screen.getAllByTestId("remote-image")[0].getAttribute("data-server-id")).toBe(
      "server-1",
    );

    view.rerender(
      <UserMessage message="look" imageSources={["/tmp/a.png"]} timestamp={TIMESTAMP} />,
    );
    expect(screen.getByTestId("remote-image").getAttribute("data-occurrence-key")).toBe(
      "user:message:0",
    );

    view.rerender(
      <UserMessage
        message="look"
        images={[image("img-1")]}
        imageSources={["/tmp/a.png"]}
        timestamp={TIMESTAMP}
      />,
    );
    expect(screen.queryByTestId("remote-image")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Open image attachment" })).toHaveLength(1);
  });

  it("lists non-image attachments by name and type", () => {
    const attachments: AgentAttachment[] = [
      { type: "text", mimeType: "text/plain", title: "notes.txt", text: "remember" },
      {
        type: "text",
        mimeType: "text/plain",
        title: "Earlier chat",
        text: "…",
        contextKind: "chat_history",
      },
    ];
    render(<UserMessage message="" attachments={attachments} timestamp={TIMESTAMP} />);

    expect(screen.getByText("notes.txt")).toBeTruthy();
    expect(screen.getByText("Earlier chat")).toBeTruthy();
    expect(screen.getByText("Previous conversation")).toBeTruthy();
  });

  it.each([
    [
      { kind: "schedule", scheduleId: "schedule-1", runId: "run-7", name: "Nightly" } as const,
      "Schedule “Nightly” · run run-7",
    ],
    [
      { kind: "schedule", scheduleId: "schedule-1", runId: "run-7" } as const,
      "Schedule · run run-7",
    ],
    [{ kind: "bot_wake" } as const, "Ait notifications"],
    [{ kind: "bot_instructions" } as const, "Sent by Ait"],
    [{ kind: "ticket_pull", ticketId: "ticket-1", pull: 42 } as const, "Pull request #42 · Ait"],
    [{ kind: "ticket_answer", ticketId: "ticket-1" } as const, "Answer to your question · Ait"],
    [{ kind: "agent_notice" } as const, "Agent notice · Ait"],
  ])("names the Ait component that wrote the input: %o", (origin, label) => {
    render(<UserMessage message="generated" origin={origin} timestamp={TIMESTAMP} />);
    expect(screen.getByTestId("user-message-origin").textContent).toBe(label);
  });

  it("shows no origin label for input from an unrecognised writer", () => {
    render(
      <UserMessage
        message="generated"
        origin={{ kind: "other", other: "future_writer" }}
        timestamp={TIMESTAMP}
      />,
    );
    expect(screen.queryByTestId("user-message-origin")).toBeNull();
  });

  it("renders a voice turn as its transcript instead of a text bubble", () => {
    render(
      <UserMessage
        message="hello there"
        voiceTranscript={[
          { role: "user", text: "hello there" },
          { role: "assistant", text: "hi" },
        ]}
        timestamp={TIMESTAMP}
      />,
    );
    expect(screen.getByTestId("voice-transcript")).toBeTruthy();
    expect(screen.getByTestId("voice-transcript-assistant").textContent).toContain("hi");
    expect(screen.queryByTestId("user-message")).toBeNull();
  });

  it("drops its own outer margins when the surrounding list supplies the spacing", () => {
    const view = render(<UserMessage message="one" timestamp={TIMESTAMP} />);
    const spaced = screen.getByTestId("user-message").style.marginTop;
    expect(spaced).not.toBe("");

    view.rerender(
      <MessageOuterSpacingProvider disableOuterSpacing>
        <UserMessage message="one" timestamp={TIMESTAMP} />
      </MessageOuterSpacingProvider>,
    );
    expect(screen.getByTestId("user-message").style.marginTop).toBe("");
  });

  it("tightens the gap between consecutive messages of one group", () => {
    const view = render(
      <UserMessage message="one" timestamp={TIMESTAMP} isFirstInGroup isLastInGroup />,
    );
    const standalone = screen.getByTestId("user-message").style.marginBottom;

    view.rerender(
      <UserMessage message="one" timestamp={TIMESTAMP} isFirstInGroup isLastInGroup={false} />,
    );
    const grouped = screen.getByTestId("user-message").style.marginBottom;
    expect(Number.parseFloat(grouped)).toBeLessThan(Number.parseFloat(standalone));
  });
});

describe("AssistantTurnFooter", () => {
  const completedAt = new Date(TIMESTAMP);

  it("shows the turn duration and swaps to the end time while hovered", () => {
    render(
      <AssistantTurnFooter
        getContent={() => "body"}
        completedAt={completedAt}
        durationMs={65_000}
      />,
    );

    const timestamp = formatMessageTimestamp(completedAt);
    const label = screen.getByRole("button", { name: `Worked for 1m 5s, ended ${timestamp}` });
    const visible = () => label.querySelector("[aria-hidden]")?.parentElement?.lastElementChild;
    expect(visible()?.textContent).toBe("Worked for 1m 5s");

    fireEvent.pointerEnter(label, { pointerType: "mouse" });
    expect(visible()?.textContent).toBe(timestamp);

    fireEvent.pointerLeave(label, { pointerType: "mouse" });
    expect(visible()?.textContent).toBe("Worked for 1m 5s");

    // On the web the swap follows the pointer; a click does not pin the end time.
    fireEvent.click(label);
    expect(visible()?.textContent).toBe("Worked for 1m 5s");
  });

  it("shows the end time directly for a turn whose start was not seen", () => {
    render(<AssistantTurnFooter getContent={() => "body"} completedAt={completedAt} />);
    const timestamp = formatMessageTimestamp(completedAt);
    expect(screen.getByLabelText(timestamp)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /ended/ })).toBeNull();
  });

  it("shows only the copy button when neither duration nor end time is known", () => {
    render(<AssistantTurnFooter getContent={() => "body"} durationMs={null} />);
    expect(screen.getAllByRole("button").map((node) => node.getAttribute("aria-label"))).toEqual([
      "Copy turn",
    ]);
  });

  it("copies the whole turn and skips the clipboard when the turn is empty", async () => {
    const content = { current: "" };
    render(<AssistantTurnFooter getContent={() => content.current} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy turn" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.writeClipboard).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Copy turn" })).toBeTruthy();

    content.current = "# Answer";
    fireEvent.click(screen.getByRole("button", { name: "Copy turn" }));
    await screen.findByRole("button", { name: "Copied" });
    expect(mocks.writeClipboard).toHaveBeenCalledWith("# Answer", "default-clipboard-environment");
  });

  it("offers forking the turn only when a fork handler is supplied", () => {
    const onFork = vi.fn();
    const view = render(<AssistantTurnFooter getContent={() => "body"} />);
    expect(screen.queryByTestId("fork-menu")).toBeNull();

    view.rerender(<AssistantTurnFooter getContent={() => "body"} onFork={onFork} />);
    fireEvent.click(screen.getByTestId("fork-menu"));
    expect(onFork).toHaveBeenCalledWith("workspace");
  });
});

describe("LiveElapsed", () => {
  it("ticks once a second while active and freezes when the turn stops", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(TIMESTAMP + 5_000));
    const startedAt = new Date(TIMESTAMP);
    const view = render(<LiveElapsed startedAt={startedAt} testID="elapsed" />);
    expect(screen.getByTestId("elapsed").textContent).toBe("5s");

    act(() => {
      vi.advanceTimersByTime(2_000); // virtual time
    });
    expect(screen.getByTestId("elapsed").textContent).toBe("7s");

    view.rerender(<LiveElapsed startedAt={startedAt} active={false} testID="elapsed" />);
    act(() => {
      vi.advanceTimersByTime(10_000); // virtual time
    });
    expect(screen.getByTestId("elapsed").textContent).toBe("7s");
  });

  it("never shows a negative duration for a start time ahead of the local clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(TIMESTAMP));
    render(<LiveElapsed startedAt={new Date(TIMESTAMP + 30_000)} testID="elapsed" />);
    expect(screen.getByTestId("elapsed").textContent).toBe("0s");
  });
});

describe("AssistantMessage", () => {
  it("renders a finished message as settled markdown with its image context", () => {
    render(
      <AssistantMessage
        occurrenceKey="assistant-1"
        message="**done**"
        phase="complete"
        serverId="server-1"
        workspaceRoot="/repo"
      />,
    );
    const markdown = screen.getByTestId("markdown");
    expect(markdown.textContent).toBe("**done**");
    expect(markdown.getAttribute("data-streaming")).toBe("false");
    expect(markdown.getAttribute("data-workspace-root")).toBe("/repo");
    expect(markdown.getAttribute("data-server-id")).toBe("server-1");
    expect(screen.queryByTestId("assistant-message-capped-notice")).toBeNull();
  });

  it("marks the markdown as streaming until the turn completes", () => {
    render(<AssistantMessage occurrenceKey="assistant-1" message="partial" phase="streaming" />);
    expect(screen.getByTestId("markdown").getAttribute("data-streaming")).toBe("true");
  });

  it("caps an oversized message and says how large the full message is", () => {
    const message = "é".repeat(600_000);
    const view = render(
      <AssistantMessage occurrenceKey="assistant-1" message={message} phase="complete" />,
    );
    expect(screen.getByTestId("markdown").textContent?.length).toBeLessThan(message.length);
    expect(screen.getByTestId("assistant-message-capped-notice").textContent).toBe(
      "This message was capped (1200000 bytes).",
    );

    view.rerender(
      <AssistantMessage
        occurrenceKey="assistant-1"
        message={message}
        phase="complete"
        renderFullContent
      />,
    );
    expect(screen.getByTestId("markdown").textContent?.length).toBe(message.length);
    expect(screen.queryByTestId("assistant-message-capped-notice")).toBeNull();
  });

  it("tags the message with its reveal progress only while render profiling is on", () => {
    const view = render(
      <AssistantMessage occurrenceKey="assistant-1" message="hello" phase="complete" />,
    );
    const node = () => screen.getByTestId("assistant-message");
    expect(node().getAttribute("data-message-text")).toBe("true");
    expect(node().getAttribute("data-reveal-key")).toBeNull();

    mocks.renderProfile = true;
    view.rerender(
      <AssistantMessage occurrenceKey="assistant-2" message="hello!" phase="complete" />,
    );
    expect(node().getAttribute("data-reveal-key")).toBe("assistant-2");
    expect(node().getAttribute("data-reveal-length")).toBe("6");
  });

  it("records the measured height against the rendered markdown", async () => {
    render(
      <AssistantMessage
        occurrenceKey="assistant-1"
        message="hello"
        phase="complete"
        serverId="server-1"
        workspaceRoot="/repo"
      />,
    );
    await reportLayout(screen.getByTestId("assistant-message"), { left: 0, width: 320 });
    await waitFor(() =>
      expect(mocks.setAssistantMessageHeight).toHaveBeenCalledWith(
        expect.objectContaining({
          markdown: "hello",
          imageContext: { serverId: "server-1", workspaceRoot: "/repo" },
          width: 320,
          height: 20,
        }),
      ),
    );
  });

  it("removes the padding on the sides that touch neighbouring content", () => {
    const view = render(
      <AssistantMessage occurrenceKey="assistant-1" message="hello" phase="complete" />,
    );
    const node = () => screen.getByTestId("assistant-message");
    const padded = node().style.paddingTop;
    expect(Number.parseFloat(padded)).toBeGreaterThan(0);

    view.rerender(
      <AssistantMessage
        occurrenceKey="assistant-1"
        message="hello"
        phase="complete"
        spacing="compactTop"
      />,
    );
    expect(node().style.paddingTop).toBe("0px");
    expect(node().style.paddingBottom).toBe(padded);

    view.rerender(
      <AssistantMessage
        occurrenceKey="assistant-1"
        message="hello"
        phase="complete"
        spacing="compactBoth"
      />,
    );
    expect(node().style.paddingTop).toBe("0px");
    expect(node().style.paddingBottom).toBe("0px");
  });
});

describe("SpeakMessage, Notification and CompactionMarker", () => {
  it("labels spoken text as something the agent said aloud", () => {
    render(<SpeakMessage message="Build finished" />);
    const node = screen.getByTestId("speak-message");
    expect(node.textContent).toBe("SpokeBuild finished");
  });

  it("colours a notification by its level", () => {
    const background = (message: string) => {
      let node: HTMLElement | null = screen.getByText(message);
      while (node && !node.style.backgroundColor) node = node.parentElement;
      return node?.style.backgroundColor;
    };
    const view = render(<Notification level="info" message="Heads up" />);
    const info = background("Heads up");

    view.rerender(<Notification level="warning" message="Careful" />);
    const warning = background("Careful");
    view.rerender(<Notification level="error" message="Broken" />);
    const error = background("Broken");

    expect(new Set([info, warning, error]).size).toBe(3);
    expect(error).toBe("rgba(239, 68, 68, 0.1)");
  });

  it("describes how the context was compacted", () => {
    const view = render(<CompactionMarker status="loading" />);
    expect(screen.getByText("Compacting...")).toBeTruthy();

    view.rerender(<CompactionMarker status="completed" trigger="auto" preTokens={120_000} />);
    expect(view.container.textContent).toContain("Context automatically compacted");
  });
});

describe("TodoListCard", () => {
  const items = [
    { text: "Write tests", completed: true },
    { text: "Ship", completed: false },
  ];

  it("announces a created list and expands to show its tasks", () => {
    render(<TodoListCard items={items} activity={{ type: "created", count: 2 }} />);

    const toggle = screen.getByRole("button", { name: /Created 2 tasks/ });
    expect(screen.queryByText("Write tests")).toBeNull();

    fireEvent.click(toggle);
    expect(screen.getByText("Write tests")).toBeTruthy();
    expect(screen.getByText("Ship")).toBeTruthy();

    fireEvent.click(toggle);
    expect(screen.queryByText("Write tests")).toBeNull();
  });

  it.each([
    ["added", "Added"],
    ["started", "Started"],
    ["completed", "Completed"],
  ] as const)("names the task that was %s", (type, label) => {
    render(<TodoListCard items={items} activity={{ type, task: "Ship" }} />);
    expect(screen.getByRole("button").textContent).toBe(`${label}Ship`);
  });

  it("says so when a task update leaves the list empty", () => {
    render(<TodoListCard items={[]} activity={{ type: "completed", task: "Ship" }} />);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText("No tasks yet.")).toBeTruthy();
  });

  it("stays silent for an empty initial snapshot", () => {
    const view = render(<TodoListCard items={[]} activity={{ type: "created", count: 0 }} />);
    expect(view.container.textContent).toBe("");
  });
});

describe("ExpandableBadge", () => {
  it("is a plain label when it has nothing to expand", () => {
    render(<ExpandableBadge label="Thinking" isExpanded={false} testID="badge" />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("badge").textContent).toBe("Thinking");
  });

  it("renders its details only while expanded", () => {
    const renderDetails = vi.fn(() => <span>detail body</span>);
    const onToggle = vi.fn();
    const view = render(
      <ExpandableBadge
        label="Read"
        secondaryLabel="src/a.ts"
        isExpanded={false}
        onToggle={onToggle}
        renderDetails={renderDetails}
      />,
    );
    expect(renderDetails).not.toHaveBeenCalled();
    expect(screen.queryByText("detail body")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Read/ }));
    expect(onToggle).toHaveBeenCalledTimes(1);

    view.rerender(
      <ExpandableBadge
        label="Read"
        secondaryLabel="src/a.ts"
        isExpanded
        onToggle={onToggle}
        renderDetails={renderDetails}
      />,
    );
    expect(screen.getByText("detail body")).toBeTruthy();
  });

  it("offers opening the file only while hovered, without toggling the badge", () => {
    const onToggle = vi.fn();
    const onOpenFile = vi.fn();
    render(
      <ExpandableBadge
        label="Edit"
        secondaryLabel="src/a.ts"
        isExpanded={false}
        onToggle={onToggle}
        onOpenFile={onOpenFile}
        testID="badge"
      />,
    );
    expect(screen.queryByTestId("tool-call-open-file")).toBeNull();

    fireEvent.pointerEnter(screen.getByTestId("badge"));
    const openFile = screen.getByRole("button", { name: "Open file" });
    fireEvent.click(openFile);
    expect(onOpenFile).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();

    fireEvent.pointerLeave(screen.getByTestId("badge"));
    expect(screen.queryByTestId("tool-call-open-file")).toBeNull();
  });

  it("brightens the open-file icon while the pointer is on it", () => {
    render(
      <ExpandableBadge
        label="Edit"
        secondaryLabel="src/a.ts"
        isExpanded={false}
        onToggle={vi.fn()}
        onOpenFile={vi.fn()}
        testID="badge"
      />,
    );
    fireEvent.pointerEnter(screen.getByTestId("badge"));
    const openFile = screen.getByTestId("tool-call-open-file");
    const icon = () =>
      openFile.querySelector('[data-icon="FileSymlink"]')!.getAttribute("data-color");
    const resting = icon();
    // react-native-web hovers on pointerenter/leave, or the mouse events without pointer events.
    const mouse = (phase: "enter" | "leave") => {
      for (const type of [`pointer${phase}`, `mouse${phase}`]) {
        const event = new MouseEvent(type);
        Object.defineProperty(event, "pointerType", { value: "mouse" });
        act(() => {
          openFile.dispatchEvent(event);
        });
      }
    };

    mouse("enter");
    expect(icon()).not.toBe(resting);
    mouse("leave");
    expect(icon()).toBe(resting);
  });

  it("dims the header while it is pressed and restores it on release", () => {
    render(<ExpandableBadge label="Edit" isExpanded={false} onToggle={vi.fn()} testID="badge" />);
    const header = screen.getByRole("button", { name: "Edit" });
    expect(header.style.opacity).toBe("");

    fireEvent.keyDown(header, { key: "Enter" });
    expect(header.style.opacity).toBe("0.9");
    fireEvent.keyUp(header, { key: "Enter" });
    expect(header.style.opacity).toBe("");

    // A press that ends with the pointer leaving the badge must not stay dimmed.
    fireEvent.keyDown(header, { key: "Enter" });
    fireEvent.pointerEnter(screen.getByTestId("badge"));
    fireEvent.pointerLeave(screen.getByTestId("badge"));
    expect(header.style.opacity).toBe("");
  });

  it("sweeps a shimmer across the measured label while loading", async () => {
    const view = render(
      <ExpandableBadge label="Running" secondaryLabel="npm test" isExpanded={false} isLoading />,
    );
    const keyframes = document.getElementById("paseo-toolcall-shimmer-keyframes");
    expect(keyframes?.textContent).toContain("@keyframes paseo-toolcall-shimmer");

    const [label, shimmerLabel] = screen.getAllByText("Running");
    const [secondary, shimmerSecondary] = screen.getAllByText("npm test");
    expect(shimmerLabel.style.animation).toContain("paseo-toolcall-shimmer");

    await reportLayout(label, { left: 30, width: 60 });
    await reportLayout(secondary, { left: 98, width: 102 });

    // The sweep spans from the label's left edge to the secondary label's right edge (30..200),
    // with a peak 22% of that span wide, clamped to at least 42px.
    await waitFor(() =>
      expect(shimmerLabel.style.getPropertyValue("--paseo-shimmer-end")).toBe("170px"),
    );
    expect(shimmerLabel.style.getPropertyValue("--paseo-shimmer-start")).toBe("-42px");
    expect(shimmerSecondary.style.getPropertyValue("--paseo-shimmer-start")).toBe("-110px");
    expect(shimmerSecondary.style.getPropertyValue("--paseo-shimmer-end")).toBe("102px");
    expect(shimmerLabel.style.backgroundSize).toBe("42px 100%");

    view.rerender(<ExpandableBadge label="Running" secondaryLabel="npm test" isExpanded={false} />);
    expect(screen.getAllByText("Running")).toHaveLength(1);
  });

  it("reuses one shimmer keyframe rule and repairs it when it was altered", () => {
    const view = render(<ExpandableBadge label="One" isExpanded={false} isLoading />);
    render(<ExpandableBadge label="Two" isExpanded={false} isLoading />);
    expect(document.querySelectorAll("#paseo-toolcall-shimmer-keyframes")).toHaveLength(1);

    const keyframes = document.getElementById("paseo-toolcall-shimmer-keyframes") as HTMLElement;
    const css = keyframes.textContent;
    keyframes.textContent = "/* stale */";
    view.rerender(<ExpandableBadge label="One" isExpanded={false} />);
    view.rerender(<ExpandableBadge label="One" isExpanded={false} isLoading />);
    expect(keyframes.textContent).toBe(css);
  });

  it("shows a warning instead of the tool icon for a failed call", () => {
    const Icon = vi.fn(() => <span data-testid="tool-icon" />);
    const view = render(<ExpandableBadge label="Bash" icon={Icon} isExpanded={false} />);
    expect(screen.getByTestId("tool-icon")).toBeTruthy();

    expect(view.container.querySelector('[data-icon="TriangleAlertIcon"]')).toBeNull();

    view.rerender(<ExpandableBadge label="Bash" icon={Icon} isExpanded={false} isError />);
    expect(screen.queryByTestId("tool-icon")).toBeNull();
    expect(view.container.querySelector('[data-icon="TriangleAlertIcon"]')).not.toBeNull();
  });

  it("swaps the tool icon for a disclosure chevron while hovered or expanded", () => {
    const Icon = () => <span data-testid="tool-icon" />;
    render(
      <ExpandableBadge
        label="Bash"
        icon={Icon}
        isExpanded={false}
        onToggle={vi.fn()}
        testID="badge"
      />,
    );
    expect(screen.getByTestId("tool-icon")).toBeTruthy();

    fireEvent.pointerEnter(screen.getByTestId("badge"));
    expect(screen.queryByTestId("tool-icon")).toBeNull();
    fireEvent.pointerLeave(screen.getByTestId("badge"));
    expect(screen.getByTestId("tool-icon")).toBeTruthy();
  });

  it("uses the tighter bottom gap unless it ends a run of badges", () => {
    const view = render(<ExpandableBadge label="Bash" isExpanded={false} testID="badge" />);
    const inner = Number.parseFloat(screen.getByTestId("badge").style.marginBottom);

    view.rerender(
      <ExpandableBadge label="Bash" isExpanded={false} isLastInSequence testID="badge" />,
    );
    expect(Number.parseFloat(screen.getByTestId("badge").style.marginBottom)).toBeGreaterThan(
      inner,
    );

    view.rerender(
      <MessageOuterSpacingProvider disableOuterSpacing>
        <ExpandableBadge label="Bash" isExpanded={false} isLastInSequence testID="badge" />
      </MessageOuterSpacingProvider>,
    );
    expect(screen.getByTestId("badge").style.marginBottom).toBe("");
  });

  it("does not re-render for a new parent render that changes nothing it shows", () => {
    const renderDetails = vi.fn(() => <span>detail body</span>);
    const onToggle = vi.fn();
    const badge = (label: string) => (
      <ExpandableBadge label={label} isExpanded onToggle={onToggle} renderDetails={renderDetails} />
    );
    const view = render(badge("Read"));
    expect(renderDetails).toHaveBeenCalledTimes(1);

    view.rerender(badge("Read"));
    expect(renderDetails).toHaveBeenCalledTimes(1);

    view.rerender(badge("Read file"));
    expect(renderDetails).toHaveBeenCalledTimes(2);
  });
});

describe("ExpandableBadge detail scrolling", () => {
  function renderScrollableDetail() {
    const outerWheel = vi.fn();
    const renderDetails = () => (
      <div data-testid="scroller" style={{ overflowY: "auto", overflowX: "auto" }}>
        <span data-testid="row">row</span>
      </div>
    );
    render(
      <div onWheel={outerWheel}>
        <ExpandableBadge label="Read" isExpanded onToggle={vi.fn()} renderDetails={renderDetails} />
      </div>,
    );
    const scroller = screen.getByTestId("scroller");
    const size = (values: Record<string, number>) => {
      for (const [key, value] of Object.entries(values)) {
        Object.defineProperty(scroller, key, { configurable: true, writable: true, value });
      }
    };
    size({ scrollHeight: 500, clientHeight: 100, scrollWidth: 400, clientWidth: 100 });
    return { outerWheel, scroller, row: screen.getByTestId("row") };
  }

  it("keeps a wheel inside the detail while the detail can still scroll that way", () => {
    const { outerWheel, scroller, row } = renderScrollableDetail();

    fireEvent.wheel(row, { deltaY: 40 });
    expect(outerWheel).not.toHaveBeenCalled();

    // At the top edge an upward wheel has nowhere to go inside the detail.
    fireEvent.wheel(row, { deltaY: -40 });
    expect(outerWheel).toHaveBeenCalledTimes(1);

    scroller.scrollTop = 400;
    fireEvent.wheel(row, { deltaY: 40 });
    expect(outerWheel).toHaveBeenCalledTimes(2);
    fireEvent.wheel(row, { deltaY: -40 });
    expect(outerWheel).toHaveBeenCalledTimes(2);
  });

  it("treats a shift-wheel as horizontal scrolling", () => {
    const { outerWheel, scroller, row } = renderScrollableDetail();
    scroller.scrollTop = 400;

    // Vertically exhausted, but shift turns the wheel sideways where there is room.
    fireEvent.wheel(row, { deltaY: 40, shiftKey: true });
    expect(outerWheel).not.toHaveBeenCalled();

    scroller.scrollLeft = 300;
    fireEvent.wheel(row, { deltaX: 40 });
    expect(outerWheel).toHaveBeenCalledTimes(1);
    fireEvent.wheel(row, { deltaX: -40 });
    expect(outerWheel).toHaveBeenCalledTimes(1);
  });

  it("follows the dominant axis of a diagonal wheel, falling back to the other axis", () => {
    const { outerWheel, scroller, row } = renderScrollableDetail();
    scroller.scrollTop = 400;
    scroller.scrollLeft = 300;

    fireEvent.wheel(row, { deltaY: 40, deltaX: 10 });
    expect(outerWheel).toHaveBeenCalledTimes(1);

    scroller.scrollLeft = 0;
    fireEvent.wheel(row, { deltaY: 40, deltaX: 10 });
    fireEvent.wheel(row, { deltaY: 10, deltaX: 40 });
    expect(outerWheel).toHaveBeenCalledTimes(1);
  });

  it("lets a wheel through when the detail has no scrollable content or no movement", () => {
    const { outerWheel, scroller, row } = renderScrollableDetail();
    fireEvent.wheel(row, { deltaY: 0 });
    expect(outerWheel).toHaveBeenCalledTimes(1);

    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 100 });
    fireEvent.wheel(row, { deltaY: 40 });
    expect(outerWheel).toHaveBeenCalledTimes(2);

    scroller.style.overflowY = "hidden";
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 500 });
    fireEvent.wheel(row, { deltaY: 40 });
    expect(outerWheel).toHaveBeenCalledTimes(3);
  });

  it("measures from the parent element when the wheel starts on a text node", () => {
    const { outerWheel, row } = renderScrollableDetail();
    fireEvent.wheel(row.firstChild as Text, { deltaY: 40 });
    expect(outerWheel).not.toHaveBeenCalled();
  });
});

describe("ToolCall", () => {
  const shellDetail: ToolCallDetail = {
    type: "shell",
    command: "npm test",
    output: "ok",
    exitCode: 0,
  };

  it("expands a completed call inline with its details", () => {
    render(
      <ToolCall toolName="Bash" status="completed" detail={shellDetail} maxDetailHeight={240} />,
    );
    const badge = screen.getByTestId("tool-call-badge");
    expect(badge.textContent).toContain("npm test");
    expect(screen.queryByTestId("tool-detail")).toBeNull();

    fireEvent.click(screen.getByRole("button"));
    const detail = screen.getByTestId("tool-detail");
    expect(JSON.parse(detail.textContent ?? "")).toEqual(shellDetail);
    expect(detail.getAttribute("data-tool-name")).toBe("Bash");
    expect(detail.getAttribute("data-max-height")).toBe("240");
    expect(mocks.openToolCall).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole("button")[0]);
    expect(screen.queryByTestId("tool-detail")).toBeNull();
  });

  it("starts expanded when asked to", () => {
    render(<ToolCall toolName="Bash" status="completed" detail={shellDetail} defaultExpanded />);
    expect(screen.getByTestId("tool-detail")).toBeTruthy();
  });

  it("opens the details in the bottom sheet on a compact layout", () => {
    mocks.isCompact = true;
    render(<ToolCall toolName="Bash" status="completed" detail={shellDetail} />);

    fireEvent.click(screen.getByRole("button"));
    expect(screen.queryByTestId("tool-detail")).toBeNull();
    expect(mocks.openToolCall).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: "Bash", detail: shellDetail }),
    );
  });

  it("stays inline on a compact layout when the surface forces it", () => {
    mocks.isCompact = true;
    render(<ToolCall toolName="Bash" status="completed" detail={shellDetail} forceInline />);

    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByTestId("tool-detail")).toBeTruthy();
    expect(mocks.openToolCall).not.toHaveBeenCalled();
  });

  it("builds a generic detail from raw arguments and result", () => {
    render(
      <ToolCall
        toolName="custom_tool"
        status="completed"
        args={{ query: "x" }}
        result={{ rows: 2 }}
        defaultExpanded
      />,
    );
    expect(JSON.parse(screen.getByTestId("tool-detail").textContent ?? "")).toEqual({
      type: "unknown",
      input: { query: "x" },
      output: { rows: 2 },
    });
  });

  it("cannot be opened when the call carries no details at all", () => {
    render(<ToolCall toolName="custom_tool" status="completed" />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("tool-call-badge").textContent).not.toBe("");
  });

  it("shimmers while the call runs and passes the failure text to the details", () => {
    const view = render(<ToolCall toolName="Bash" status="running" detail={shellDetail} />);
    // The label is drawn a second time as the shimmer overlay while the call runs.
    expect(screen.getAllByText("npm test")).toHaveLength(2);

    view.rerender(
      <ToolCall
        toolName="Bash"
        status="failed"
        detail={shellDetail}
        error="exit 1"
        defaultExpanded
      />,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByTestId("tool-detail").getAttribute("data-error-text")).toContain("exit 1");
  });

  it("opens the edited file from the hovered badge", () => {
    const onOpenFilePath = vi.fn();
    render(
      <ToolCall
        toolName="Read"
        status="completed"
        detail={{ type: "read", filePath: "/repo/src/a.ts", content: "x" }}
        onOpenFilePath={onOpenFilePath}
      />,
    );
    fireEvent.pointerEnter(screen.getByTestId("tool-call-badge"));
    fireEvent.click(screen.getByRole("button", { name: "Open file" }));
    expect(onOpenFilePath).toHaveBeenCalledWith("/repo/src/a.ts");
  });

  it("does not offer opening a file without a handler", () => {
    render(
      <ToolCall
        toolName="Read"
        status="completed"
        detail={{ type: "read", filePath: "/repo/src/a.ts", content: "x" }}
      />,
    );
    fireEvent.pointerEnter(screen.getByTestId("tool-call-badge"));
    expect(screen.queryByRole("button", { name: "Open file" })).toBeNull();
  });

  it("shows a proposed plan as a plan card instead of a badge", () => {
    render(
      <ToolCall
        toolName="ExitPlanMode"
        status="completed"
        detail={{ type: "plan", text: "1. Do the thing" }}
      />,
    );
    expect(screen.getByTestId("timeline-plan-card")).toBeTruthy();
    expect(screen.getByTestId("markdown").textContent).toBe("1. Do the thing");
    expect(screen.queryByTestId("tool-call-badge")).toBeNull();
  });

  it("keeps its expanded state across parent renders that change nothing", () => {
    const props = { toolName: "Bash", status: "completed", detail: shellDetail } as const;
    const view = render(<ToolCall {...props} />);
    fireEvent.click(screen.getByRole("button"));
    view.rerender(<ToolCall {...props} />);
    expect(screen.getByTestId("tool-detail")).toBeTruthy();

    view.rerender(<ToolCall {...props} status="failed" />);
    expect(screen.getByTestId("tool-detail")).toBeTruthy();
  });

  it("titles a thinking block in the active language", async () => {
    render(<ToolCall toolName="thinking" status="executing" args="weighing the options" />);
    expect(screen.getByTestId("tool-call-badge").textContent).toContain("Thinking");

    await act(async () => {
      await i18n.changeLanguage("zh-CN");
    });
    expect(screen.getByTestId("tool-call-badge").textContent).toContain("思考过程");
  });

  it("keeps the protocol title for a call that only shares the thinking name", () => {
    render(
      <ToolCall
        toolName="thinking"
        status="completed"
        detail={{ type: "shell", command: "ls", output: "a.ts" }}
      />,
    );
    const badge = screen.getByTestId("tool-call-badge").textContent ?? "";
    expect(badge).toContain("Shell");
    expect(badge).not.toContain("Thinking");
  });
});
