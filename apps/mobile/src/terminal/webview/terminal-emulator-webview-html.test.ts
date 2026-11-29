import { describe, expect, it } from "vitest";
import { terminalEmulatorWebViewHtml } from "./terminal-emulator-webview-html";

describe("terminal webview document", () => {
  it("is a complete HTML document with one inline script and no external resources", () => {
    expect(terminalEmulatorWebViewHtml.startsWith("<!doctype html>")).toBe(true);
    expect(terminalEmulatorWebViewHtml.trimEnd().endsWith("</html>")).toBe(true);
    // The WebView loads this string offline: nothing may be fetched by URL.
    expect(terminalEmulatorWebViewHtml).not.toMatch(/<script[^>]*\ssrc=/);
    expect(terminalEmulatorWebViewHtml).not.toMatch(/<link[^>]*\shref=/);
  });

  it("locks the viewport so the terminal cannot be pinch-zoomed", () => {
    const viewport = /<meta\s+name="viewport"\s+content="([^"]*)"/.exec(
      terminalEmulatorWebViewHtml,
    );

    expect(viewport?.[1]).toContain("width=device-width");
    expect(viewport?.[1]).toContain("user-scalable=no");
    expect(viewport?.[1]).toContain("viewport-fit=cover");
  });

  it("bundles the bridge the native side talks to", () => {
    for (const marker of [
      "__PASEO_TERMINAL_WEBVIEW_RECEIVE__",
      "__PASEO_TERMINAL_WEBVIEW_BLUR__",
      "ReactNativeWebView",
      "bridgeReady",
      "rendererReady",
      "terminal-root",
    ]) {
      expect(terminalEmulatorWebViewHtml, marker).toContain(marker);
    }
  });
});
