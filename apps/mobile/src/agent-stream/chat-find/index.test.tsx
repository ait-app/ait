/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetainedPanelActiveContext } from "@/hooks/use-retained-panel-active";
import type { StreamItem } from "@/types/stream";
import type { StreamViewportHandle } from "../strategy";
import { ChatFind, ChatFindExpansion, useChatFindSelectedMessageId } from "./index.web";
import type { ChatFindProps } from "./types";

const h = vi.hoisted(() => ({
  interactive: true,
  overlayActive: false,
  client: null as { searchAgentTimeline: (input: unknown) => Promise<unknown> } | null,
  fetchAgentTimeline: vi.fn(),
  reveal: vi.fn(),
  clear: vi.fn(),
  viewportInput: null as {
    getBindings(): Record<string, unknown>;
    getRoot(): HTMLElement | null;
    highlightName: string;
  } | null,
  widgetFocus: vi.fn(),
}));

vi.mock("react-i18next", () => {
  const translation = {
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
  };
  return { useTranslation: () => translation };
});
// The find widget is another feature's; this stand-in exposes the props ChatFind drives.
vi.mock("@/pane-find", async () => {
  const { createElement, forwardRef, useImperativeHandle } = await import("react");
  const { isFindShortcut } = await import("@/pane-find/find-shortcut");
  interface WidgetProps {
    query: string;
    status: string;
    canNavigate: boolean;
    onQueryChange(query: string): void;
    onNext(): void;
    onPrevious(): void;
    onClose(): void;
  }
  return {
    isFindShortcut,
    findShortcutPlatform: () => ({ isMac: false }),
    PaneFind: forwardRef(function PaneFindStub(props: WidgetProps, ref) {
      useImperativeHandle(ref, () => ({ focus: h.widgetFocus }), []);
      return createElement(
        "div",
        {
          "data-testid": "pane-find",
          "data-status": props.status,
          "data-can-navigate": String(props.canNavigate),
        },
        createElement("input", {
          "aria-label": "query",
          value: props.query,
          onChange: (event: { target: { value: string } }) =>
            props.onQueryChange(event.target.value),
        }),
        createElement("button", { onClick: props.onNext }, "next"),
        createElement("button", { onClick: props.onPrevious }, "previous"),
        createElement("button", { onClick: props.onClose }, "close"),
      );
    }),
  };
});
vi.mock("@/components/ui/button", async () => {
  const { createElement } = await import("react");
  return {
    Button: ({ onPress, children }: { onPress: () => void; children: ReactNode }) =>
      createElement("button", { onClick: onPress }, children),
  };
});
vi.mock("@/panels/pane-context", () => ({
  usePaneFocus: () => ({ isInteractive: h.interactive }),
}));
vi.mock("@/lib/overlay-root", () => ({ hasActiveWebOverlay: () => h.overlayActive }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => h.client,
    fetchAgentTimeline: h.fetchAgentTimeline,
  }),
}));
// Revealing a match needs a layout engine; the rendered-DOM half has its own tests.
vi.mock("./viewport.web", () => ({
  createFindViewport: (input: NonNullable<typeof h.viewportInput>) => {
    h.viewportInput = input;
    return { reveal: h.reveal, clear: h.clear };
  },
}));

const SEARCH_DEBOUNCE_MS = 120;

function assistant(id: string, seq: number, epoch = "e1"): StreamItem {
  return {
    kind: "assistant_message",
    id,
    text: `Answer ${id}`,
    timestamp: new Date("2026-04-20T00:00:00.000Z"),
    timelineCursor: { epoch, seq },
  };
}

function Expansion({ messageId }: { messageId: string }) {
  const selected = useChatFindSelectedMessageId();
  return (
    <ChatFindExpansion messageId={messageId}>
      {(full) => (
        <span data-testid={`row-${messageId}`} data-full={String(full)} data-selected={selected} />
      )}
    </ChatFindExpansion>
  );
}

const viewport: StreamViewportHandle = {
  focus: vi.fn(),
  scrollToBottom: vi.fn(),
  prepareForViewportChange: vi.fn(),
};

function createProps(overrides: Partial<ChatFindProps> = {}): ChatFindProps {
  return {
    agentId: "agent-1",
    serverId: "server-1",
    epoch: "e1",
    items: [assistant("a1", 5), assistant("a2", 9)],
    viewportRef: { current: viewport },
    revealLoadedMessage: () => true,
    visibleMessageIds: { has: () => true },
    children: (
      <>
        <Expansion messageId="a1" />
        <Expansion messageId="a2" />
      </>
    ),
    ...overrides,
  };
}

function mount(overrides: Partial<ChatFindProps> = {}, active = true) {
  let props = createProps(overrides);
  const tree = (isActive: boolean) => (
    <RetainedPanelActiveContext.Provider value={isActive}>
      <ChatFind {...props} />
    </RetainedPanelActiveContext.Provider>
  );
  const view = render(tree(active));
  return {
    ...view,
    update(next: Partial<ChatFindProps> = {}, isActive = true) {
      props = { ...props, ...next };
      view.rerender(tree(isActive));
    },
  };
}

function pressFind(init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "f",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    document.body.dispatchEvent(event);
  });
  return event;
}

function widget(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-testid="pane-find"]');
}

function status(container: HTMLElement): string | undefined {
  return widget(container)?.dataset.status;
}

/** Types a query and lets the debounced search and everything it awaits run. */
async function search(container: HTMLElement, query: string) {
  fireEvent.change(widget(container)!.querySelector("input")!, { target: { value: query } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS); // virtual time
  });
}

function button(container: HTMLElement, label: string): HTMLElement {
  const match = Array.from(container.querySelectorAll("button")).find(
    (element) => element.textContent === label,
  );
  if (!match) throw new Error(`Missing button ${label}`);
  return match;
}

function searchResult(locations: { role: string; seq: number; count?: number }[], epoch = "e1") {
  return { epoch, locations, nextCursor: null };
}

let searchAgentTimeline: ReturnType<typeof vi.fn<(input: unknown) => Promise<unknown>>>;

beforeEach(() => {
  vi.useFakeTimers();
  h.interactive = true;
  h.overlayActive = false;
  searchAgentTimeline = vi.fn<(input: unknown) => Promise<unknown>>();
  h.client = { searchAgentTimeline };
  h.reveal.mockResolvedValue({ occurrence: 0, count: 1 });
  h.fetchAgentTimeline.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
  h.viewportInput = null;
});

describe("ChatFind shortcut", () => {
  it("opens on the find shortcut and keeps the browser's own find closed", () => {
    const { container } = mount();
    expect(widget(container)).toBeNull();

    const event = pressFind();

    expect(widget(container)).not.toBeNull();
    expect(event.defaultPrevented).toBe(true);
    expect(status(container)).toBe("");
  });

  it("returns focus to the widget when the shortcut is pressed while it is open", () => {
    mount();
    pressFind();
    h.widgetFocus.mockClear();

    pressFind();

    expect(h.widgetFocus).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["another key", { key: "g" }],
    ["an IME composition", { isComposing: true }],
  ])("ignores %s", (_label, init) => {
    const { container } = mount();

    const event = pressFind(init);

    expect(widget(container)).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });

  it("leaves the shortcut to an overlay that is open above the chat", () => {
    h.overlayActive = true;
    const { container } = mount();

    expect(pressFind().defaultPrevented).toBe(false);
    expect(widget(container)).toBeNull();
  });

  it("leaves a shortcut another handler already took", () => {
    const { container } = mount();
    const claim = (event: Event) => event.preventDefault();
    window.addEventListener("keydown", claim, true);
    try {
      pressFind();
    } finally {
      window.removeEventListener("keydown", claim, true);
    }

    expect(widget(container)).toBeNull();
  });

  it("does not listen while its pane is not the interactive one or its panel is hidden", () => {
    h.interactive = false;
    const unfocused = mount();
    pressFind();
    expect(widget(unfocused.container)).toBeNull();
    unfocused.unmount();

    h.interactive = true;
    const hidden = mount({}, false);
    pressFind();
    expect(widget(hidden.container)).toBeNull();
  });
});

describe("ChatFind search", () => {
  it("searches the agent's timeline and reports the position of the revealed match", async () => {
    searchAgentTimeline.mockResolvedValue(
      searchResult([
        { role: "assistant", seq: 5, count: 2 },
        { role: "assistant", seq: 9, count: 1 },
      ]),
    );
    h.reveal.mockResolvedValue({ occurrence: 0, count: 2 });
    const { container } = mount();
    pressFind();

    fireEvent.change(widget(container)!.querySelector("input")!, { target: { value: "beta" } });
    expect(status(container)).toBe("paneFind.searching");
    expect(searchAgentTimeline).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS); // virtual time
    });

    expect(searchAgentTimeline).toHaveBeenCalledWith({
      agentId: "agent-1",
      query: "beta",
      cursor: undefined,
    });
    expect(h.reveal).toHaveBeenCalledWith("a1", "beta", 0, expect.any(AbortSignal));
    expect(status(container)).toBe('paneFind.position {"current":1,"total":3}');
    expect(widget(container)?.dataset.canNavigate).toBe("true");
    // The selected message lifts its render cap so the whole of it can be searched.
    expect(container.querySelector<HTMLElement>('[data-testid="row-a1"]')?.dataset).toMatchObject({
      full: "true",
      selected: "a1",
    });
    expect(container.querySelector<HTMLElement>('[data-testid="row-a2"]')?.dataset.full).toBe(
      "false",
    );
    expect(h.fetchAgentTimeline).not.toHaveBeenCalled();
  });

  it("steps through the occurrences in a message and on to the next message", async () => {
    searchAgentTimeline.mockResolvedValue(
      searchResult([
        { role: "assistant", seq: 5, count: 2 },
        { role: "assistant", seq: 9, count: 1 },
      ]),
    );
    h.reveal.mockImplementation(async (messageId: string, _query: string, occurrence: number) =>
      messageId === "a1"
        ? { occurrence: occurrence < 0 ? 1 : occurrence, count: 2 }
        : { occurrence: 0, count: 1 },
    );
    const { container } = mount();
    pressFind();
    await search(container, "beta");

    await act(async () => {
      button(container, "next").click();
    });
    expect(h.reveal).toHaveBeenLastCalledWith("a1", "beta", 1, expect.any(AbortSignal));
    expect(status(container)).toBe('paneFind.position {"current":2,"total":3}');

    await act(async () => {
      button(container, "next").click();
    });
    expect(h.reveal).toHaveBeenLastCalledWith("a2", "beta", 0, expect.any(AbortSignal));
    expect(status(container)).toBe('paneFind.position {"current":3,"total":3}');

    await act(async () => {
      button(container, "previous").click();
    });
    expect(h.reveal).toHaveBeenLastCalledWith("a1", "beta", -1, expect.any(AbortSignal));
    expect(status(container)).toBe('paneFind.position {"current":2,"total":3}');
  });

  it("says so when nothing matches", async () => {
    searchAgentTimeline.mockResolvedValue(searchResult([]));
    const { container } = mount();
    pressFind();

    await search(container, "beta");

    expect(status(container)).toBe("paneFind.noMatches");
    expect(widget(container)?.dataset.canNavigate).toBe("false");
    expect(h.reveal).not.toHaveBeenCalled();
  });

  it("loads the part of the timeline a match is in before revealing it", async () => {
    const prompt: StreamItem = {
      kind: "user_message",
      id: "u1",
      text: "Prompt",
      timestamp: new Date("2026-04-20T00:00:00.000Z"),
      timelineCursor: { epoch: "e1", seq: 4 },
    };
    searchAgentTimeline.mockResolvedValue(searchResult([{ role: "assistant", seq: 2 }]));
    // The match is in a response before the loaded window, which starts at a prompt.
    const view = mount({ items: [prompt, assistant("a1", 5)] });
    pressFind();

    await search(view.container, "beta");

    expect(h.fetchAgentTimeline).toHaveBeenCalledTimes(1);
    expect(h.fetchAgentTimeline.mock.calls[0]!.slice(0, 2)).toEqual(["server-1", "agent-1"]);
    expect(status(view.container)).toBe("paneFind.loading");
    expect(h.reveal).not.toHaveBeenCalled();

    // The fetched history arrives through the stream items.
    await act(async () => {
      view.update({ items: [assistant("a0", 2), prompt, assistant("a1", 5)] });
    });

    expect(h.reveal).toHaveBeenCalledWith("a0", "beta", 0, expect.any(AbortSignal));
    expect(status(view.container)).toBe('paneFind.position {"current":1,"total":1}');
  });

  it("explains a failed host search and searches again on retry", async () => {
    searchAgentTimeline.mockRejectedValueOnce(new Error("socket closed"));
    searchAgentTimeline.mockResolvedValue(searchResult([{ role: "assistant", seq: 5 }]));
    const { container } = mount();
    pressFind();

    await search(container, "beta");

    expect(status(container)).toBe("paneFind.failed");
    expect(container.textContent).toContain("paneFind.connectionFailure");

    button(container, "paneFind.retry").click();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS); // virtual time
    });

    expect(searchAgentTimeline).toHaveBeenCalledTimes(2);
    expect(status(container)).toBe('paneFind.position {"current":1,"total":1}');
    expect(container.textContent).not.toContain("paneFind.connectionFailure");
  });

  it("fails as a connection problem when the host has no client", async () => {
    h.client = null;
    const { container } = mount();
    pressFind();

    await search(container, "beta");

    expect(status(container)).toBe("paneFind.failed");
    expect(container.textContent).toContain("paneFind.connectionFailure");
  });

  it("says the match could not be shown when revealing it fails", async () => {
    searchAgentTimeline.mockResolvedValue(searchResult([{ role: "assistant", seq: 5 }]));
    h.reveal.mockRejectedValue(new Error("Could not reveal this match; retry"));
    const { container } = mount();
    pressFind();

    await search(container, "beta");

    expect(container.textContent).toContain("paneFind.revealFailure");
  });

  it("drops its results when the timeline is replaced under them", async () => {
    searchAgentTimeline.mockResolvedValue(searchResult([{ role: "assistant", seq: 5 }]));
    const view = mount();
    pressFind();
    await search(view.container, "beta");
    expect(status(view.container)).toBe('paneFind.position {"current":1,"total":1}');

    act(() => view.update({ epoch: "e2", items: [assistant("b1", 1, "e2")] }));

    expect(status(view.container)).toBe("paneFind.failed");
    expect(view.container.textContent).toContain("paneFind.historyChangedFailure");
  });
});

describe("ChatFind closing", () => {
  it("closes from the widget, clears the highlight and returns focus to the transcript", async () => {
    searchAgentTimeline.mockResolvedValue(searchResult([{ role: "assistant", seq: 5 }]));
    const { container } = mount();
    pressFind();
    await search(container, "beta");
    h.clear.mockClear();

    act(() => button(container, "close").click());

    expect(widget(container)).toBeNull();
    expect(h.clear).toHaveBeenCalled();
    expect(viewport.focus).toHaveBeenCalledTimes(1);
    expect(container.querySelector<HTMLElement>('[data-testid="row-a1"]')?.dataset.full).toBe(
      "false",
    );
  });

  it("searches the previous query again when it is reopened", async () => {
    searchAgentTimeline.mockResolvedValue(searchResult([{ role: "assistant", seq: 5 }]));
    const { container } = mount();
    pressFind();
    await search(container, "beta");
    act(() => button(container, "close").click());

    pressFind();
    expect(status(container)).toBe("paneFind.searching");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS); // virtual time
    });

    expect(searchAgentTimeline).toHaveBeenCalledTimes(2);
    expect(status(container)).toBe('paneFind.position {"current":1,"total":1}');
  });

  it("closes when its panel is hidden", () => {
    const view = mount();
    pressFind();
    expect(widget(view.container)).not.toBeNull();

    act(() => view.update({}, false));

    expect(widget(view.container)).toBeNull();
  });
});

describe("ChatFind viewport bindings", () => {
  // Each mounted ::highlight() rule costs a style resolution per element in the window.
  it("styles its own highlight only while it is open", () => {
    const { container } = mount();
    expect(container.querySelector("style")).toBeNull();

    pressFind();
    expect(container.querySelector("style")?.textContent).toContain(
      `::highlight(${h.viewportInput!.highlightName})`,
    );

    act(() => button(container, "close").click());
    expect(container.querySelector("style")).toBeNull();
  });

  it("hands the viewport the latest bindings and its root", () => {
    const first = () => true;
    const view = mount({ revealLoadedMessage: first });
    const input = h.viewportInput!;

    expect(input.highlightName).toMatch(/^paseo-chat-find-\d+$/);
    expect(input.getRoot()).toBe(view.container.firstElementChild);
    expect(input.getBindings().revealLoadedMessage).toBe(first);

    const second = () => false;
    view.update({ revealLoadedMessage: second });

    expect(h.viewportInput).toBe(input);
    expect(input.getBindings().revealLoadedMessage).toBe(second);
  });
});

describe("chat find on native", () => {
  it("renders the transcript untouched and never selects a message", async () => {
    // Vite resolves "./index" to the web file; the native one is named by extension.
    const nativePath: string = "./index.tsx";
    const native = (await import(/* @vite-ignore */ nativePath)) as typeof import("./index");
    const children = <span>transcript</span>;

    expect(native.ChatFind(createProps({ children }))).toBe(children);
    expect(native.ChatFindExpansion({ messageId: "a1", children: (full) => String(full) })).toBe(
      "false",
    );
    expect(native.useChatFindSelectedMessageId()).toBeNull();
  });
});
