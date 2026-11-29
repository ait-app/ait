// @vitest-environment jsdom
import { forwardRef, useImperativeHandle } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { MermaidFenceHost } from "./host.native";

interface WebViewProps {
  onMessage: (event: { nativeEvent: { data: string } }) => void;
  onShouldStartLoadWithRequest: (load: { url: string }) => boolean;
  scrollEnabled: boolean;
  source: { html: string };
}

const webViews = vi.hoisted(() => ({
  mounted: [] as { props: unknown; injected: string[] }[],
}));

vi.mock("react-native-webview", () => ({
  WebView: forwardRef(function WebView(props: WebViewProps, ref) {
    const interactive = props.scrollEnabled;
    let record = webViews.mounted.find(
      (entry) => (entry.props as WebViewProps).scrollEnabled === interactive,
    );
    if (!record) {
      record = { props, injected: [] };
      webViews.mounted.push(record);
    }
    record.props = props;
    const { injected } = record;
    useImperativeHandle(ref, () => ({
      injectJavaScript: (script: string) => injected.push(script),
    }));
    return <div data-testid={interactive ? "viewer-webview" : "preview-webview"} />;
  }),
}));
vi.mock("react-native-unistyles", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-unistyles")>();
  const runtime = { insets: { top: 0, right: 0, bottom: 0, left: 0 } };
  return {
    ...actual,
    StyleSheet: {
      ...actual.StyleSheet,
      // The shared stub passes no runtime, and this file reads the safe-area insets from it.
      create: (styles: unknown) =>
        typeof styles === "function" ? styles(actual.useUnistyles().theme, runtime) : styles,
    },
  };
});
vi.mock("@/components/highlighted-code-block", () => ({
  HighlightedCodeBlock: ({ code }: { code: string }) => <pre data-testid="source">{code}</pre>,
}));

function webView(kind: "preview" | "viewer") {
  const record = webViews.mounted.find(
    (entry) => (entry.props as WebViewProps).scrollEnabled === (kind === "viewer"),
  );
  if (!record) throw new Error(`no ${kind} WebView is mounted`);
  return { props: record.props as WebViewProps, injected: record.injected };
}

function send(kind: "preview" | "viewer", message: unknown) {
  act(() => webView(kind).props.onMessage({ nativeEvent: { data: JSON.stringify(message) } }));
}

/** The render requests injected into a WebView, in order. */
function requests(kind: "preview" | "viewer") {
  return webView(kind).injected.map((script) => {
    const match =
      /^window\.__PASEO_MERMAID_RUNTIME_RECEIVE__ && window\.__PASEO_MERMAID_RUNTIME_RECEIVE__\((.*)\); true;$/s.exec(
        script,
      );
    if (!match) throw new Error(`unexpected injected script: ${script}`);
    return JSON.parse(match[1]) as Record<string, unknown>;
  });
}

const textStyle = { backgroundColor: "#eee", padding: 12, borderRadius: 8 };
const inheritedStyles = { color: "#111" };

function mount(code: string, phase: "streaming" | "complete" = "complete") {
  return render(
    <MermaidFenceHost
      code={code}
      phase={phase}
      inheritedStyles={inheritedStyles}
      textStyle={textStyle}
    />,
  );
}

function preview() {
  return screen.getByLabelText("Diagram");
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  webViews.mounted.length = 0;
});

describe("native Mermaid fence", () => {
  it("shows the source until the runtime has drawn the diagram", () => {
    const code = "graph TD\nnative-->source\n";
    mount(code);

    expect(screen.getByTestId("source").textContent).toBe(code);
    expect(preview().getAttribute("aria-disabled")).toBe("true");
    // Nothing is sent before the page inside the WebView says its bridge is up.
    expect(requests("preview")).toEqual([]);

    send("preview", { type: "bridgeReady" });
    expect(requests("preview")).toEqual([
      { type: "render", revision: 1, source: code, colorScheme: "light", interactive: false },
    ]);

    send("preview", {
      type: "rendered",
      revision: 1,
      source: code,
      colorScheme: "light",
      height: 200,
      width: 320,
    });
    expect(screen.queryByTestId("source")).toBeNull();
    expect(preview().getAttribute("aria-disabled")).toBeNull();
    expect(screen.getByTestId("preview-webview").parentElement?.style.height).toBe("200px");
  });

  it("caps a tall diagram's preview height", () => {
    const code = "graph TD\ntall-->diagram\n";
    mount(code);
    send("preview", { type: "bridgeReady" });
    send("preview", {
      type: "rendered",
      revision: 1,
      source: code,
      colorScheme: "light",
      height: 2000,
      width: 320,
    });
    expect(screen.getByTestId("preview-webview").parentElement?.style.height).toBe("480px");
  });

  it("keeps the source when the runtime cannot render it", () => {
    const code = "graph TD\nbroken-->\n";
    mount(code);
    send("preview", { type: "bridgeReady" });
    send("preview", { type: "renderError", revision: 1 });

    expect(screen.getByTestId("source").textContent).toBe(code);
    expect(preview().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(preview());
    expect(screen.queryByTestId("viewer-webview")).toBeNull();
  });

  it("ignores WebView messages that are not runtime messages", () => {
    const code = "graph TD\nnoise-->ignored\n";
    mount(code);
    act(() => webView("preview").props.onMessage({ nativeEvent: { data: "{not json" } }));
    send("preview", { type: "somethingElse" });
    send("preview", { type: "rendered", revision: 1, source: code });

    expect(requests("preview")).toEqual([]);
    expect(screen.getByTestId("source").textContent).toBe(code);
  });

  it("sends the next revision once the previous render settles", () => {
    const first = "graph TD\nA-->B\n";
    const second = "graph TD\nA-->B\nB-->C\n";
    const view = mount(first, "streaming");
    send("preview", { type: "bridgeReady" });
    view.rerender(
      <MermaidFenceHost
        code={second}
        phase="streaming"
        inheritedStyles={inheritedStyles}
        textStyle={textStyle}
      />,
    );
    // One render at a time: the second waits for the first to come back.
    expect(requests("preview").map((request) => request.revision)).toEqual([1]);

    send("preview", {
      type: "rendered",
      revision: 1,
      source: first,
      colorScheme: "light",
      height: 100,
      width: 100,
    });
    expect(requests("preview").map((request) => request.source)).toEqual([first, second]);
  });

  it("only lets the WebView load its own inline document", () => {
    mount("graph TD\nA-->B\n");
    const { onShouldStartLoadWithRequest, source } = webView("preview").props;
    expect(source.html).toContain("default-src 'none'");
    expect(onShouldStartLoadWithRequest({ url: "about:blank" })).toBe(true);
    expect(onShouldStartLoadWithRequest({ url: "data:text/html,<p>x</p>" })).toBe(true);
    expect(onShouldStartLoadWithRequest({ url: "https://example.com/" })).toBe(false);
    expect(onShouldStartLoadWithRequest({ url: "file:///etc/passwd" })).toBe(false);
  });

  it("opens a zoomable viewer that can show the source and close again", () => {
    const code = "graph TD\nviewer-->opens\n";
    mount(code);
    send("preview", { type: "bridgeReady" });
    send("preview", {
      type: "rendered",
      revision: 1,
      source: code,
      colorScheme: "light",
      height: 200,
      width: 320,
    });

    fireEvent.click(preview());
    expect(screen.getByTestId("viewer-webview")).toBeTruthy();
    send("viewer", { type: "bridgeReady" });
    expect(requests("viewer")).toEqual([
      { type: "render", revision: 1, source: code, colorScheme: "light", interactive: true },
    ]);
    send("viewer", {
      type: "rendered",
      revision: 1,
      source: code,
      colorScheme: "light",
      height: 200,
      width: 320,
    });

    fireEvent.click(screen.getByLabelText("View source"));
    expect(screen.getByTestId("source").textContent).toBe(code);
    fireEvent.click(screen.getByLabelText("View diagram"));
    expect(screen.queryByTestId("source")).toBeNull();

    fireEvent.click(screen.getByLabelText("Close"));
    expect(screen.queryByTestId("viewer-webview")).toBeNull();
    expect(screen.getByTestId("preview-webview")).toBeTruthy();
  });
});
