import { describe, expect, it } from "vitest";
import { isSearchTemplate, resolveAddressInput, SEARCH_TEMPLATES } from "./address-input";

const bing = (q: string) => `https://www.bing.com/search?q=${q}`;

describe("human address bar input", () => {
  it.each([
    ["  ", null],
    // explicit scheme, no whitespace
    ["https://x", "https://x"],
    ["javascript:alert(1)", "javascript:alert(1)"],
    ["file:///etc/passwd", "file:///etc/passwd"],
    ["mailto:a@b.c", "mailto:a@b.c"],
    ["about:blank", "about:blank"],
    // scheme followed by text: only well-known schemes navigate
    ["javascript: alert(1)", "javascript: alert(1)"],
    ["https://a.com/x y", "https://a.com/x y"],
    // protocol-relative
    ["//example.org", "https://example.org"],
    // local and IP hosts
    ["localhost", "http://localhost"],
    ["localhost:3000", "http://localhost:3000"],
    ["myhost:8080/path", "https://myhost:8080/path"],
    ["[::1]:3000", "http://[::1]:3000"],
    ["127.0.0.1:8080", "http://127.0.0.1:8080"],
    ["192.168.1.1", "http://192.168.1.1"],
    ["192.168.1.1/admin", "http://192.168.1.1/admin"],
    // dotted hosts with a TLD-like last label
    ["example.com", "https://example.com"],
    ["example.com/docs", "https://example.com/docs"],
    ["example.org:8080/a?b=1#c", "https://example.org:8080/a?b=1#c"],
    ["docs.rs", "https://docs.rs"],
    ["bun.sh", "https://bun.sh"],
    ["readme.md", "https://readme.md"],
    ["bücher.de", "https://bücher.de"],
    ["a.xn--p1ai", "https://a.xn--p1ai"],
    // local paths become file: URLs and are never searched
    ["/home/me/notes.txt", "file:///home/me/notes.txt"],
    ["~/x", "file:///~/x"],
    ["./a", "file:///./a"],
    ["../a", "file:///../a"],
    ["C:\\Users\\x", "file:///C:\\Users\\x"],
    ["C:\\Users\\my docs\\a.txt", "file:///C:\\Users\\my docs\\a.txt"],
  ])("navigates %s", (input, expected) => {
    expect(resolveAddressInput(input, SEARCH_TEMPLATES.Bing)).toBe(expected);
  });

  it.each([
    ["react", bing("react")],
    ["Error: cannot find module 'x'", bing("Error%3A+cannot+find+module+'x'")],
    ["note: buy milk", bing("note%3A+buy+milk")],
    ["next.js", bing("next.js")],
    ["node.js", bing("node.js")],
    ["v1.2.3", bing("v1.2.3")],
    ["1.5", bing("1.5")],
    ["main.ts", bing("main.ts")],
    ["Rust 生命周期", bing("Rust+%E7%94%9F%E5%91%BD%E5%91%A8%E6%9C%9F")],
    ["C++ 怎么编译", bing("C%2B%2B+%E6%80%8E%E4%B9%88%E7%BC%96%E8%AF%91")],
    ["example.com search terms", bing("example.com+search+terms")],
    ["what is 1.5", bing("what+is+1.5")],
    ["localhost:3000 not working", bing("localhost%3A3000+not+working")],
  ])("searches %s", (input, expected) => {
    expect(resolveAddressInput(input, SEARCH_TEMPLATES.Bing)).toBe(expected);
  });

  it.each([
    ["Bing", "www.bing.com", "q"],
    ["Google", "www.google.com", "q"],
    ["Baidu", "www.baidu.com", "wd"],
  ] as const)("encodes a query exactly once for %s", (engine, host, key) => {
    const query = "C++ 入门 & 进阶 #1";
    const result = new URL(resolveAddressInput(query, SEARCH_TEMPLATES[engine])!);
    expect(result.hostname).toBe(host);
    expect(result.searchParams.get(key)).toBe(query);
  });

  it("uses each engine's exact search URL", () => {
    expect(resolveAddressInput("react hooks", SEARCH_TEMPLATES.Google)).toBe(
      "https://www.google.com/search?q=react+hooks",
    );
    expect(resolveAddressInput("生命周期", SEARCH_TEMPLATES.Baidu)).toBe(
      "https://www.baidu.com/s?wd=%E7%94%9F%E5%91%BD%E5%91%A8%E6%9C%9F",
    );
  });

  it.each([
    ["https://duckduckgo.com/?q=%s", "a b&c", "https://duckduckgo.com/?q=a+b%26c"],
    ["https://wiki.example/wiki/%s", "a b/c", "https://wiki.example/wiki/a%20b%2Fc"],
    ["https://x.test/%s?q=%s", "a b", "https://x.test/a%20b?q=a+b"],
    ["https://x.test/s?q=%s&alt=%s", "a b", "https://x.test/s?q=a+b&alt=a+b"],
    [
      "http://localhost:8888/search?q=%s",
      "hello world",
      "http://localhost:8888/search?q=hello+world",
    ],
  ])("fills the query into %s", (template, query, expected) => {
    expect(resolveAddressInput(query, template)).toBe(expected);
  });

  it("keeps addresses off a custom template", () => {
    expect(resolveAddressInput("example.com/docs", "http://localhost:8888/search?q=%s")).toBe(
      "https://example.com/docs",
    );
  });
});

describe("search templates", () => {
  it.each([
    "https://duckduckgo.com/?q=%s",
    "  http://localhost:8888/search?q=%s ",
    "https://x.test/%s/%s",
    ...Object.values(SEARCH_TEMPLATES),
  ])("accepts %s", (value) => {
    expect(isSearchTemplate(value)).toBe(true);
  });

  it.each([
    "javascript:%s",
    "file:///%s",
    "https://duckduckgo.com/?q=",
    "",
    "   ",
    "ftp://x/%s",
    "not a url %s",
  ])("rejects %j", (value) => {
    expect(isSearchTemplate(value)).toBe(false);
  });
});
