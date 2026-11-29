/** @vitest-environment jsdom */
import React, { createRef, useEffect, useImperativeHandle } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GestureResponderEvent } from "react-native";
import type { TerminalState } from "@ait/protocol/messages";
import type { TerminalEmulatorHandle, TerminalEmulatorProps } from "./terminal-emulator-contract";
import WebViewTerminalEmulator from "./terminal-emulator-webview.native";

interface WebViewProps {
  ref: React.Ref<{ injectJavaScript: (script: string) => void; requestFocus: () => void }>;
  source: { html: string };
  onMessage: (event: { nativeEvent: { data: string } }) => void;
  onLoadStart: (event: unknown) => void;
  onContentProcessDidTerminate: (event: unknown) => void;
  onRenderProcessGone: (event: unknown) => void;
  onTouchStart: (event: GestureResponderEvent) => void;
  onTouchMove: (event: GestureResponderEvent) => void;
  onTouchEnd: (event: GestureResponderEvent) => void;
  onTouchCancel: (event: GestureResponderEvent) => void;
}

const h = vi.hoisted(() => ({
  webView: null as WebViewProps | null,
  documents: 0,
  injected: [] as string[],
  requestFocus: vi.fn(),
  dismissKeyboard: vi.fn(),
  openExternalUrl: vi.fn(async () => {}),
}));

// The native WebView is replaced by a recorder: scripts injected into the page are collected, and
// the test plays the page's side of the bridge through `onMessage`.
vi.mock("react-native-webview", () => ({
  WebView: (props: WebViewProps) => {
    h.webView = props;
    useImperativeHandle(
      props.ref,
      () => ({
        injectJavaScript: (script: string) => h.injected.push(script),
        requestFocus: h.requestFocus,
      }),
      [],
    );
    useEffect(() => {
      h.documents += 1;
    }, []);
    return <div data-testid="webview" />;
  },
}));
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return { ...actual, Keyboard: { ...actual.Keyboard, dismiss: h.dismissKeyboard } };
});
vi.mock("../terminal/webview/terminal-emulator-webview-html", () => ({
  terminalEmulatorWebViewHtml: "<html><body>terminal</body></html>",
}));
vi.mock("../utils/open-external-url", () => ({ openExternalUrl: h.openExternalUrl }));

const RECEIVE_PREFIX =
  "window.__PASEO_TERMINAL_WEBVIEW_RECEIVE__ && window.__PASEO_TERMINAL_WEBVIEW_RECEIVE__(";
const RECEIVE_SUFFIX = "); true;";

/** The bridge messages delivered to the page so far, in order. */
function delivered(): Array<Record<string, unknown>> {
  return h.injected
    .filter((script) => script.startsWith(RECEIVE_PREFIX))
    .map(
      (script) =>
        JSON.parse(script.slice(RECEIVE_PREFIX.length, -RECEIVE_SUFFIX.length)) as Record<
          string,
          unknown
        >,
    );
}

function deliveredOfType(type: string): Array<Record<string, unknown>> {
  return delivered().filter((message) => message.type === type);
}

/** A message posted by the page to the app. */
function fromPage(message: unknown) {
  act(() => {
    h.webView?.onMessage({
      nativeEvent: { data: typeof message === "string" ? message : JSON.stringify(message) },
    });
  });
}

function touch(x: number, y: number): GestureResponderEvent {
  return { nativeEvent: { pageX: x, pageY: y } } as GestureResponderEvent;
}

type Extra = Partial<TerminalEmulatorProps>;

const THEME = { background: "#0b0b0b", foreground: "#e6e6e6" };
const NO_MODIFIERS = { ctrl: false, shift: false, alt: false };

function mount(props: Extra = {}) {
  const ref = createRef<TerminalEmulatorHandle>();
  const element = (extra: Extra) => (
    <WebViewTerminalEmulator
      ref={ref}
      streamKey="stream-1"
      supportsTerminalInputModeReplay
      scrollbackLines={1000}
      xtermTheme={THEME}
      pendingModifiers={NO_MODIFIERS}
      {...props}
      {...extra}
    />
  );
  const view = render(element({}));
  return {
    handle: () => ref.current!,
    rerender: (extra: Extra) => view.rerender(element(extra)),
    unmount: () => view.unmount(),
  };
}

/** Mounts and completes the page handshake for `stream-1`. */
function mountReady(props: Extra = {}) {
  const terminal = mount(props);
  act(() => h.webView?.onLoadStart({}));
  fromPage({ type: "bridgeReady" });
  fromPage({ type: "rendererReady", streamKey: "stream-1", isReady: true });
  return terminal;
}

beforeEach(() => {
  vi.useFakeTimers();
  h.webView = null;
  h.documents = 0;
  h.injected.length = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("webview terminal emulator", () => {
  it("loads the terminal page and mounts the stream once the page bridge is ready", () => {
    const initialSnapshot = { rows: 2, cols: 3 } as TerminalState;
    mount({
      testId: "legacy-terminal",
      initialSnapshot,
      fontFamily: "Menlo",
      fontSize: 13,
      xtermTheme: { background: "#101010" },
      pendingModifiers: { ctrl: true, shift: false, alt: false },
      swipeGesturesEnabled: true,
    });
    expect(screen.getByTestId("legacy-terminal")).toBeTruthy();
    expect(h.webView?.source).toEqual({ html: "<html><body>terminal</body></html>" });
    expect(delivered()).toEqual([]);

    fromPage({ type: "bridgeReady" });
    expect(delivered()).toEqual([
      {
        type: "mount",
        streamKey: "stream-1",
        initialSnapshot,
        scrollbackLines: 1000,
        theme: { background: "#101010" },
        fontFamily: "Menlo",
        fontSize: 13,
        pendingModifiers: { ctrl: true, shift: false, alt: false },
        swipeGesturesEnabled: true,
      },
    ]);
  });

  it("queues messages until the bridge is ready and delivers them after the mount", () => {
    const terminal = mount();
    act(() => {
      terminal.handle().writeOutput(new TextEncoder().encode("early output"));
      terminal.handle().paste("pasted");
    });
    expect(delivered()).toEqual([]);

    fromPage({ type: "bridgeReady" });
    expect(delivered().map((message) => message.type)).toEqual(["mount", "writeOutput", "paste"]);
    expect(delivered()[1]).toEqual({
      type: "writeOutput",
      streamKey: "stream-1",
      text: "early output",
    });
  });

  it("reports renderer readiness from the page", () => {
    const onRendererReadyChange = vi.fn();
    const terminal = mountReady({ onRendererReadyChange });
    expect(onRendererReadyChange.mock.calls).toEqual([[{ streamKey: "stream-1", isReady: true }]]);

    fromPage({ type: "rendererReady", streamKey: "stream-1", isReady: false });
    expect(onRendererReadyChange).toHaveBeenLastCalledWith({
      streamKey: "stream-1",
      isReady: false,
    });

    onRendererReadyChange.mockClear();
    terminal.unmount();
    expect(onRendererReadyChange.mock.calls).toEqual([[{ streamKey: "stream-1", isReady: false }]]);
  });

  it("mounts the new stream when the stream key changes", () => {
    const terminal = mountReady();
    terminal.rerender({ streamKey: "stream-2" });
    expect(deliveredOfType("mount").map((message) => message.streamKey)).toEqual([
      "stream-1",
      "stream-2",
    ]);
  });

  describe("recovery", () => {
    it("reloads the page when it never reports the bridge ready", () => {
      const onRendererReadyChange = vi.fn();
      mount({ onRendererReadyChange });
      act(() => h.webView?.onLoadStart({}));
      expect(h.documents).toBe(1);

      act(() => {
        vi.advanceTimersByTime(2_500);
      });
      expect(h.documents).toBe(2);
      expect(onRendererReadyChange).toHaveBeenLastCalledWith({
        streamKey: "stream-1",
        isReady: false,
      });
    });

    it("keeps the page when the bridge reports ready in time", () => {
      mount();
      act(() => h.webView?.onLoadStart({}));
      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      fromPage({ type: "bridgeReady" });
      fromPage({ type: "rendererReady", streamKey: "stream-1", isReady: true });
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(h.documents).toBe(1);
    });

    it("reloads the page when the renderer never becomes ready after a mount", () => {
      mount();
      fromPage({ type: "bridgeReady" });
      act(() => {
        vi.advanceTimersByTime(2_500);
      });
      expect(h.documents).toBe(2);

      // The fresh page handshakes again and gets a new mount.
      fromPage({ type: "bridgeReady" });
      expect(deliveredOfType("mount")).toHaveLength(2);
    });

    it("reloads the page and drops queued messages when the web process dies", () => {
      const onRendererReadyChange = vi.fn();
      const terminal = mountReady({ onRendererReadyChange });
      h.injected.length = 0;

      act(() => h.webView?.onContentProcessDidTerminate({}));
      expect(h.documents).toBe(2);
      expect(onRendererReadyChange).toHaveBeenLastCalledWith({
        streamKey: "stream-1",
        isReady: false,
      });

      act(() => terminal.handle().paste("typed while reloading"));
      expect(delivered()).toEqual([]);
      fromPage({ type: "bridgeReady" });
      expect(delivered().map((message) => message.type)).toEqual(["mount", "paste"]);

      act(() => h.webView?.onRenderProcessGone({}));
      expect(h.documents).toBe(3);
    });
  });

  describe("messages from the page", () => {
    it("forwards terminal events to their callbacks", () => {
      const callbacks = {
        onInput: vi.fn(),
        onResize: vi.fn(),
        onTerminalKey: vi.fn(),
        onPendingModifiersConsumed: vi.fn(),
        onInputModeChange: vi.fn(),
        onSwipeLeft: vi.fn(),
        onSwipeRight: vi.fn(),
        onFindRequest: vi.fn(),
        onFindResult: vi.fn(),
        onOpenLocalFileLink: vi.fn(),
      };
      mountReady(callbacks);
      const streamKey = "stream-1";

      fromPage({ type: "input", streamKey, data: "ls\r" });
      expect(callbacks.onInput).toHaveBeenCalledWith("ls\r");

      fromPage({ type: "resize", streamKey, rows: 24, cols: 80 });
      fromPage({ type: "resize", streamKey, rows: 30, cols: 100, shouldClaim: false });
      fromPage({ type: "resize", streamKey, rows: 30, cols: 100, forceClaim: true });
      expect(callbacks.onResize.mock.calls).toEqual([
        [{ rows: 24, cols: 80, shouldClaim: true, forceClaim: undefined }],
        [{ rows: 30, cols: 100, shouldClaim: false, forceClaim: undefined }],
        [{ rows: 30, cols: 100, shouldClaim: true, forceClaim: true }],
      ]);

      fromPage({
        type: "terminalKey",
        streamKey,
        key: "c",
        ctrl: true,
        shift: false,
        alt: false,
        meta: false,
      });
      expect(callbacks.onTerminalKey).toHaveBeenCalledWith({
        key: "c",
        ctrl: true,
        shift: false,
        alt: false,
        meta: false,
      });

      fromPage({ type: "pendingModifiersConsumed", streamKey });
      expect(callbacks.onPendingModifiersConsumed).toHaveBeenCalledTimes(1);

      fromPage({ type: "inputModeChange", streamKey, state: { bracketedPaste: true } });
      expect(callbacks.onInputModeChange).toHaveBeenCalledWith({ bracketedPaste: true });

      fromPage({ type: "swipeLeft", streamKey });
      fromPage({ type: "swipeRight", streamKey });
      expect(callbacks.onSwipeLeft).toHaveBeenCalledTimes(1);
      expect(callbacks.onSwipeRight).toHaveBeenCalledTimes(1);

      fromPage({ type: "findRequest", streamKey });
      expect(callbacks.onFindRequest).toHaveBeenCalledTimes(1);
      const result = { resultIndex: 0, resultCount: 3 };
      fromPage({ type: "findResult", streamKey, result });
      expect(callbacks.onFindResult).toHaveBeenCalledWith(result);

      const target = { path: "/repo/src/a.ts", line: 3 };
      fromPage({ type: "openLocalFileLink", streamKey, target, disposition: "side" });
      expect(callbacks.onOpenLocalFileLink).toHaveBeenCalledWith(target, "side");

      fromPage({ type: "openExternalUrl", streamKey, url: "https://example.com" });
      expect(h.openExternalUrl).toHaveBeenCalledWith("https://example.com");
    });

    it("ignores malformed messages, debug messages and other streams", () => {
      const onInput = vi.fn();
      mountReady({ onInput });
      fromPage("not json");
      fromPage({ type: "debug", message: "layout", details: { rows: 1 } });
      fromPage({ type: "input", streamKey: "stream-0", data: "stale" });
      expect(onInput).not.toHaveBeenCalled();
    });

    it("ignores terminal events until the stream has been mounted", () => {
      const onInput = vi.fn();
      mount({ onInput });
      fromPage({ type: "input", streamKey: "stream-1", data: "too early" });
      expect(onInput).not.toHaveBeenCalled();
    });

    it("answers a local file link request with the resolved target", async () => {
      const target = { path: "/repo/src/a.ts" };
      const onResolveLocalFileLink = vi.fn(async () => target);
      mountReady({ onResolveLocalFileLink: onResolveLocalFileLink as never });
      const source = { text: "src/a.ts" };

      fromPage({ type: "resolveLocalFileLink", streamKey: "stream-1", requestId: 7, source });
      await act(async () => {});
      expect(onResolveLocalFileLink).toHaveBeenCalledWith(source);
      expect(deliveredOfType("resolveLocalFileLinkResponse")).toEqual([
        { type: "resolveLocalFileLinkResponse", streamKey: "stream-1", requestId: 7, target },
      ]);
    });

    it("answers with no target when the link cannot be resolved", async () => {
      const onResolveLocalFileLink = vi.fn(async () => {
        throw new Error("no such file");
      });
      const terminal = mountReady({ onResolveLocalFileLink: onResolveLocalFileLink as never });
      fromPage({ type: "resolveLocalFileLink", streamKey: "stream-1", requestId: 1, source: {} });
      await act(async () => {});

      terminal.rerender({ onResolveLocalFileLink: undefined });
      fromPage({ type: "resolveLocalFileLink", streamKey: "stream-1", requestId: 2, source: {} });
      await act(async () => {});

      expect(deliveredOfType("resolveLocalFileLinkResponse")).toEqual([
        { type: "resolveLocalFileLinkResponse", streamKey: "stream-1", requestId: 1, target: null },
        { type: "resolveLocalFileLinkResponse", streamKey: "stream-1", requestId: 2, target: null },
      ]);
    });
  });

  describe("messages to the page", () => {
    it("pushes changed theme, scrollback, font, modifiers and swipe settings", () => {
      const terminal = mountReady();
      h.injected.length = 0;
      terminal.rerender({
        xtermTheme: { background: "#ffffff" },
        scrollbackLines: 5000,
        fontFamily: "Fira Code",
        fontSize: 15,
        pendingModifiers: { ctrl: false, shift: true, alt: false },
        swipeGesturesEnabled: true,
      });
      const streamKey = "stream-1";
      expect(delivered()).toEqual([
        { type: "setTheme", streamKey, theme: { background: "#ffffff" } },
        { type: "setScrollback", streamKey, lines: 5000 },
        { type: "setFont", streamKey, fontFamily: "Fira Code", fontSize: 15 },
        {
          type: "setPendingModifiers",
          streamKey,
          pendingModifiers: { ctrl: false, shift: true, alt: false },
        },
        { type: "setSwipeGesturesEnabled", streamKey, enabled: true },
      ]);
    });

    it("claims the size and focuses for a focus request, and re-measures for a resize request", () => {
      const terminal = mountReady();
      h.injected.length = 0;
      terminal.rerender({ focusRequestToken: 1 });
      expect(delivered()).toEqual([
        { type: "resize", streamKey: "stream-1", forceClaim: true },
        { type: "focus", streamKey: "stream-1" },
      ]);
      expect(h.requestFocus).toHaveBeenCalledTimes(1);

      h.injected.length = 0;
      terminal.rerender({ focusRequestToken: 1, resizeRequestToken: 1 });
      expect(delivered()).toEqual([
        { type: "resize", streamKey: "stream-1", forceClaim: false, shouldClaim: false },
      ]);
    });

    it("decodes streamed output across chunk boundaries and skips empty chunks", () => {
      const terminal = mountReady();
      h.injected.length = 0;
      const bytes = new TextEncoder().encode("é!");
      act(() => {
        terminal.handle().writeOutput(bytes.slice(0, 1));
        terminal.handle().writeOutput(bytes.slice(1));
      });
      expect(delivered()).toEqual([{ type: "writeOutput", streamKey: "stream-1", text: "é!" }]);
    });

    it("restores from a clean decoder and skips an empty restore frame", () => {
      const terminal = mountReady();
      h.injected.length = 0;
      act(() => {
        // A dangling lead byte from the interrupted stream must not leak into the restore.
        terminal.handle().writeOutput(new TextEncoder().encode("é").slice(0, 1));
        terminal.handle().restoreOutput(new TextEncoder().encode("restored"));
        terminal.handle().restoreOutput(new Uint8Array());
      });
      expect(delivered()).toEqual([
        { type: "restoreOutput", streamKey: "stream-1", text: "restored" },
      ]);
    });

    it("sends snapshot, paste, clear, size claim and find commands", () => {
      const terminal = mountReady();
      h.injected.length = 0;
      const state = { rows: 1, cols: 1 } as TerminalState;
      const streamKey = "stream-1";
      act(() => {
        terminal.handle().renderSnapshot(state);
        terminal.handle().renderSnapshot(null);
        terminal.handle().paste("text");
        terminal.handle().clear();
        terminal.handle().claimSize();
        terminal.handle().find?.setWidgetSize({ width: 200, height: 40 });
        terminal.handle().find?.search("needle", "previous");
        terminal.handle().find?.clear();
      });
      expect(delivered()).toEqual([
        { type: "renderSnapshot", streamKey, state },
        { type: "renderSnapshot", streamKey, state: null },
        { type: "paste", streamKey, text: "text" },
        { type: "clear", streamKey },
        { type: "resize", streamKey, forceClaim: true },
        { type: "findWidgetSize", streamKey, size: { width: 200, height: 40 } },
        { type: "find", streamKey, query: "needle", direction: "previous" },
        { type: "clearFind", streamKey },
      ]);
    });

    it("never lets pasted text close the injected script element", () => {
      const terminal = mountReady();
      h.injected.length = 0;
      act(() => terminal.handle().paste("</script><script>alert(1)</script>"));
      expect(h.injected[0]).not.toMatch(/<\/script/i);
      expect(delivered()).toEqual([
        { type: "paste", streamKey: "stream-1", text: "</script><script>alert(1)</script>" },
      ]);
    });

    it("refocuses the page to show the keyboard and blurs it to hide the keyboard", async () => {
      const terminal = mountReady();
      h.injected.length = 0;
      act(() => terminal.handle().showKeyboard());
      expect(delivered()).toEqual([{ type: "focus", streamKey: "stream-1", forceRefocus: true }]);
      expect(h.requestFocus).toHaveBeenCalledTimes(1);

      h.injected.length = 0;
      act(() => terminal.handle().blur());
      expect(h.injected).toEqual([
        "window.__PASEO_TERMINAL_WEBVIEW_BLUR__ && window.__PASEO_TERMINAL_WEBVIEW_BLUR__(); true;",
      ]);
      expect(h.dismissKeyboard).toHaveBeenCalledTimes(1);

      // Copying is handled inside the page's own selection menu.
      await expect(terminal.handle().copySelection({ writeText: vi.fn() })).resolves.toBe("");
    });
  });

  describe("taps", () => {
    it("focuses the terminal on a tap", () => {
      const onFocus = vi.fn();
      mountReady({ onFocus });
      h.injected.length = 0;
      act(() => {
        h.webView?.onTouchStart(touch(100, 100));
        h.webView?.onTouchMove(touch(104, 97));
        h.webView?.onTouchEnd(touch(104, 97));
      });
      expect(onFocus).toHaveBeenCalledTimes(1);
      expect(h.requestFocus).toHaveBeenCalledTimes(1);
      expect(delivered()).toEqual([{ type: "focus", streamKey: "stream-1", forceRefocus: true }]);
    });

    it("does not focus after a scroll, a cancelled touch, or a stray touch end", () => {
      const onFocus = vi.fn();
      mountReady({ onFocus });
      h.injected.length = 0;
      act(() => {
        h.webView?.onTouchStart(touch(100, 100));
        h.webView?.onTouchMove(touch(100, 140));
        h.webView?.onTouchEnd(touch(100, 140));

        h.webView?.onTouchStart(touch(100, 100));
        h.webView?.onTouchCancel(touch(100, 100));
        h.webView?.onTouchMove(touch(100, 100));
        h.webView?.onTouchEnd(touch(100, 100));
      });
      expect(onFocus).not.toHaveBeenCalled();
      expect(h.requestFocus).not.toHaveBeenCalled();
      expect(delivered()).toEqual([]);
    });
  });
});
