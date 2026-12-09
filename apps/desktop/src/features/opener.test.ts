import { describe, expect, it } from "vitest";

import { createExternalUrlOpener } from "./opener";

describe("desktop opener", () => {
  it.each(["https://example.com/docs#install", "mailto:dong@necoex.com"])(
    "passes %s to its external owner",
    async (url) => {
      const opened: string[] = [];
      const open = createExternalUrlOpener({
        open: async (url) => {
          opened.push(url);
        },
      });

      await open(url);

      expect(opened).toEqual([url]);
    },
  );

  it("does not hand unsupported schemes or relative URLs to the external owner", async () => {
    const opened: string[] = [];
    const open = createExternalUrlOpener({
      open: async (url) => {
        opened.push(url);
      },
    });

    for (const input of [
      "file:///private/data",
      "javascript:alert(1)",
      "paseo://settings",
      "/docs",
      null,
    ]) {
      await expect(open(input)).rejects.toThrow(
        "Only HTTP(S) and mailto URLs can open externally.",
      );
    }

    expect(opened).toEqual([]);
  });

  it.each([
    ["  HTTPS://Example.com/a", "https://example.com/a"],
    ["hTtP://127.0.0.1:3000", "http://127.0.0.1:3000/"],
    ["\tMAILTO:dong@necoex.com\n", "mailto:dong@necoex.com"],
    ["https://example.com/a b", "https://example.com/a%20b"],
    [
      "https://example.com/?next=javascript:alert(1)",
      "https://example.com/?next=javascript:alert(1)",
    ],
  ])("hands the parsed form of %j to its external owner", async (input, expected) => {
    const opened: string[] = [];
    const open = createExternalUrlOpener({
      open: async (url) => {
        opened.push(url);
      },
    });

    await open(input);

    expect(opened).toEqual([expected]);
  });

  it.each([
    // Scheme case, leading whitespace and control characters the URL parser strips.
    "JavaScript:alert(1)",
    "  javascript:alert(1)",
    "\njavascript:alert(1)",
    "java\tscript:alert(1)",
    "\u0001javascript:alert(1)",
    "DATA:text/html;base64,PHNjcmlwdD4=",
    "data:text/html,<script>alert(1)</script>",
    " file:///etc/passwd",
    "FILE://localhost/etc/passwd",
    "file:%2f%2f/etc/passwd",
    // Encoded or look-alike schemes never parse as an allowed scheme.
    "java%73cript:alert(1)",
    "%6Aavascript:alert(1)",
    "javascript&colon;alert(1)",
    "\uff4aavascript:alert(1)",
    "%68ttps://example.com",
    // Other schemes that reach a local handler.
    "vbscript:msgbox(1)",
    "blob:https://example.com/0f1e",
    "view-source:https://example.com",
    "smb://server/share",
    "ms-msdt:/id",
    "ait://app/settings",
    // Not absolute URLs.
    "//example.com/path",
    "\\\\server\\share",
    "https:",
    "",
  ])("rejects %j", async (input) => {
    const opened: string[] = [];
    const open = createExternalUrlOpener({
      open: async (url) => {
        opened.push(url);
      },
    });

    await expect(open(input)).rejects.toThrow("Only HTTP(S) and mailto URLs can open externally.");
    expect(opened).toEqual([]);
  });

  it("rejects values that are not strings", async () => {
    const opened: string[] = [];
    const open = createExternalUrlOpener({
      open: async (url) => {
        opened.push(url);
      },
    });

    for (const input of [undefined, 42, ["https://example.com"], new URL("https://example.com")]) {
      await expect(open(input)).rejects.toThrow(
        "Only HTTP(S) and mailto URLs can open externally.",
      );
    }

    expect(opened).toEqual([]);
  });
});
