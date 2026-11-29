// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withPreviewCsp } from "./html-preview-csp";
import { FileHtmlPreview as WebHtmlPreview } from "./html-preview.web";

interface WebViewProps {
  source: { html: string; baseUrl: string };
  originWhitelist: string[];
  onShouldStartLoadWithRequest: (request: { url: string }) => boolean;
  setSupportMultipleWindows: boolean;
  javaScriptCanOpenWindowsAutomatically: boolean;
  domStorageEnabled: boolean;
  thirdPartyCookiesEnabled: boolean;
  cacheEnabled: boolean;
  incognito: boolean;
}

const h = vi.hoisted(() => ({ webView: null as unknown }));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-native-webview", () => ({
  WebView: (props: { testID?: string }) => {
    h.webView = props;
    return <div data-testid={props.testID} />;
  },
}));

// The test resolver prefers `.web` files, so the native preview is loaded by its full file
// name; the name is held in a variable because TypeScript rejects a literal `.tsx` specifier.
const nativePreviewFile = "./html-preview.tsx";
const { FileHtmlPreview: NativeHtmlPreview } = (await import(
  /* @vite-ignore */ nativePreviewFile
)) as typeof import("./html-preview");

function webView(): WebViewProps {
  return h.webView as WebViewProps;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.webView = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FileHtmlPreview on native", () => {
  const html = "<html><head></head><body><h1>Plan</h1></body></html>";

  it("loads the document with the preview policy on an inert base URL", () => {
    render(<NativeHtmlPreview html={html} testID="file-html-preview" />);

    expect(screen.getByTestId("file-html-preview")).toBeTruthy();
    expect(webView().source).toEqual({ html: withPreviewCsp(html), baseUrl: "about:blank" });
    expect(webView().source.html).toContain("Content-Security-Policy");
  });

  it("runs every scheme through its navigation guard and keeps nothing between opens", () => {
    render(<NativeHtmlPreview html={html} />);

    expect(webView()).toMatchObject({
      originWhitelist: ["*"],
      setSupportMultipleWindows: false,
      javaScriptCanOpenWindowsAutomatically: false,
      domStorageEnabled: false,
      thirdPartyCookiesEnabled: false,
      cacheEnabled: false,
      incognito: true,
    });
  });

  it("allows the document's own first load and refuses a second one", () => {
    render(<NativeHtmlPreview html={html} />);
    const guard = webView().onShouldStartLoadWithRequest;

    expect(guard({ url: "about:blank" })).toBe(true);
    expect(guard({ url: "about:blank" })).toBe(false);
  });

  it.each([
    "https://example.test/exfiltrate?file=1",
    "data:text/html,<script>fetch('https://example.test')</script>",
    "file:///etc/passwd",
    "myapp://open",
  ])("refuses to navigate to %s, even as the first request", (url) => {
    render(<NativeHtmlPreview html={html} />);
    const guard = webView().onShouldStartLoadWithRequest;

    expect(guard({ url })).toBe(false);
    expect(guard({ url: "about:blank" })).toBe(true);
  });

  it("allows in-page fragment navigation at any time", () => {
    render(<NativeHtmlPreview html={html} />);
    const guard = webView().onShouldStartLoadWithRequest;

    expect(guard({ url: "about:blank#section" })).toBe(true);
    expect(guard({ url: "about:blank" })).toBe(true);
    expect(guard({ url: "about:blank#other" })).toBe(true);
  });

  it("allows the first load again for refreshed content", () => {
    const view = render(<NativeHtmlPreview html={html} />);
    expect(webView().onShouldStartLoadWithRequest({ url: "about:blank" })).toBe(true);

    view.rerender(<NativeHtmlPreview html={`${html}<!-- edited -->`} />);

    expect(webView().source.html).toContain("<!-- edited -->");
    expect(webView().onShouldStartLoadWithRequest({ url: "about:blank" })).toBe(true);
    expect(webView().onShouldStartLoadWithRequest({ url: "about:blank" })).toBe(false);
  });
});

describe("FileHtmlPreview on web", () => {
  const html = "<html><head></head><body><h1>Plan</h1></body></html>";

  it("renders the document in a frame that may run scripts and nothing else", () => {
    render(<WebHtmlPreview html={html} testID="file-html-preview" />);
    const frame = screen.getByTestId("file-html-preview") as HTMLIFrameElement;

    expect(frame.tagName).toBe("IFRAME");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame.getAttribute("title")).toBe("panels.file.editor.preview");
    expect(frame.getAttribute("srcdoc")).toBe(withPreviewCsp(html));
    expect(frame.hasAttribute("src")).toBe(false);
  });

  it("follows refreshed content", () => {
    const view = render(<WebHtmlPreview html={html} testID="file-html-preview" />);

    view.rerender(<WebHtmlPreview html="<p>edited</p>" testID="file-html-preview" />);

    expect(screen.getByTestId("file-html-preview").getAttribute("srcdoc")).toBe(
      withPreviewCsp("<p>edited</p>"),
    );
  });
});
