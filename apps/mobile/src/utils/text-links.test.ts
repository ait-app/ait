import { describe, expect, it } from "vitest";
import { findLinks, shortenUrl } from "./text-links";

function linksIn(text: string): string[] {
  return findLinks(text).map((link) => text.slice(link.start, link.end));
}

describe("findLinks", () => {
  it("finds each URL where it is", () => {
    const text = "see https://a.example/x and http://b.example/y?q=1";
    expect(findLinks(text)).toEqual([
      { start: 4, end: 23 },
      { start: 28, end: 50 },
    ]);
  });

  it("leaves a sentence's closing punctuation outside the URL", () => {
    expect(
      linksIn("Open https://example.com/a. Then https://example.com/b, and https://x.io/c!"),
    ).toEqual(["https://example.com/a", "https://example.com/b", "https://x.io/c"]);
  });

  it("leaves out a closing parenthesis the URL never opened, and keeps one it did", () => {
    expect(linksIn("(see https://example.com/a).")).toEqual(["https://example.com/a"]);
    expect(linksIn("https://en.wikipedia.org/wiki/Rust_(language)")).toEqual([
      "https://en.wikipedia.org/wiki/Rust_(language)",
    ]);
  });

  it("stops at the first character a URL cannot hold", () => {
    expect(linksIn("https://example.com/路径")).toEqual(["https://example.com/"]);
  });

  it("does not take a bare scheme for a URL", () => {
    expect(findLinks("https:// and http://.")).toEqual([]);
  });
});

describe("shortenUrl", () => {
  it("keeps a URL short enough to read whole", () => {
    const url = `https://example.com/${"a".repeat(44)}`;
    expect(url).toHaveLength(64);
    expect(shortenUrl(url)).toBe(url);
  });

  it("shows a longer URL by its two ends", () => {
    const url = `https://example.com/reports/2026/quarter-4/regional/sales-by-team/summary.html#q4`;
    expect(shortenUrl(url)).toBe("https://example.com/reports/2026…/summary.html#q4");
  });
});
