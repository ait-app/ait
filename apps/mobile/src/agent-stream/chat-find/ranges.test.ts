/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findMessageMatches, findMessageRows, findRenderedMatches } from "./ranges.web";

// jsdom has no CSS.escape; message ids only need quoting inside an attribute selector.
beforeEach(() => {
  if (typeof globalThis.CSS?.escape !== "function") {
    vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/["\\]/g, "\\$&") });
  }
});

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mountRoot(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  return root;
}

function row(messageId: string, content: string, attributes = ""): string {
  return `<div data-history-row-id="${messageId}:row" data-message-id="${messageId}" ${attributes}><div data-message-text="true">${content}</div></div>`;
}

function mountRow(content: string): HTMLElement {
  return mountRoot(row("m1", content)).firstElementChild as HTMLElement;
}

function texts(ranges: Range[]): string[] {
  return ranges.map((range) => range.toString());
}

describe("findMessageRows", () => {
  it("returns the rows of one message in reading order", () => {
    // An id is opaque: this one only works as a selector once it is escaped.
    const messageId = "turn\\1";
    const root = mountRoot(
      row(messageId, "<p>first</p>") +
        row("other", "<p>skip</p>") +
        row(messageId, "<p>second</p>"),
    );

    expect(findMessageRows(root, messageId).map((element) => element.textContent)).toEqual([
      "first",
      "second",
    ]);
  });

  it("finds nothing without a root", () => {
    expect(findMessageRows(null, "m1")).toEqual([]);
  });
});

describe("findRenderedMatches", () => {
  it("matches case-insensitively and reports every occurrence in a block", () => {
    const element = mountRow("<p>Deploy the app, then deploy again.</p>");

    const ranges = findRenderedMatches(element, "deploy");

    expect(texts(ranges)).toEqual(["Deploy", "deploy"]);
    expect(ranges[1]?.startOffset).toBe("Deploy the app, then ".length);
  });

  it("matches text split across inline formatting inside one block", () => {
    const element = mountRow("<p>Run <strong>npm</strong> <code>install</code> first</p>");

    const [range] = findRenderedMatches(element, "npm install");

    expect(range?.toString()).toBe("npm install");
    expect(range?.startContainer.parentElement?.tagName).toBe("STRONG");
    expect(range?.endContainer.parentElement?.tagName).toBe("CODE");
  });

  it("lets any run of whitespace in the query match any run in the text", () => {
    const element = mountRow("<p>alpha \n  beta</p>");

    expect(texts(findRenderedMatches(element, "  alpha   beta "))).toEqual(["alpha \n  beta"]);
  });

  it("treats regular-expression characters in the query literally", () => {
    const element = mountRow("<p>call fn(a.b) or fn(aXb)</p>");

    expect(texts(findRenderedMatches(element, "fn(a.b)"))).toEqual(["fn(a.b)"]);
  });

  it("never matches across two blocks", () => {
    const element = mountRow(
      '<p>ends with foo</p><p>bar starts</p><div data-paseo-markdown-tag="li">foo</div><div data-paseo-markdown-tag="li">bar</div>',
    );

    expect(findRenderedMatches(element, "foo bar")).toEqual([]);
    expect(texts(findRenderedMatches(element, "foo"))).toEqual(["foo", "foo"]);
  });

  it("separates the text before and after a nested block", () => {
    const element = mountRow("<li>one<p></p>two</li>");

    expect(findRenderedMatches(element, "onetwo")).toEqual([]);
    expect(texts(findRenderedMatches(element, "two"))).toEqual(["two"]);
  });

  it("searches text that sits in no block against the message content", () => {
    const element = mountRow("loose <span>text</span>");

    expect(texts(findRenderedMatches(element, "loose text"))).toEqual(["loose text"]);
  });

  it("skips controls and hidden or copy-ignored regions", () => {
    const element = mountRow(
      [
        "<p>visible target</p>",
        '<pre>code target<span data-paseo-markdown-ignore="true">Copy target</span></pre>',
        "<p><button>target</button></p>",
        '<p><span role="button">target</span></p>',
        '<p><span aria-hidden="true">target</span></p>',
      ].join(""),
    );

    expect(texts(findRenderedMatches(element, "target"))).toEqual(["target", "target"]);
  });

  it("ignores text outside the message content of an ordinary row", () => {
    const root = mountRoot(
      '<div data-message-id="m1"><span>target in chrome</span><div data-message-text="true"><p>target in text</p></div></div>',
    );

    expect(findRenderedMatches(root.firstElementChild as HTMLElement, "target")).toHaveLength(1);
  });

  it("finds nothing for a blank query", () => {
    const element = mountRow("<p>anything</p>");

    expect(findRenderedMatches(element, "   ")).toEqual([]);
  });

  it("searches a plugin row whole, bounded by its views, skipping what is not visible", () => {
    const root = mountRoot(
      '<div data-message-id="m1" data-plugin-row="true"><div>card title</div><div>title body</div><div data-hidden="true">title hidden</div></div>',
    );
    // jsdom has no layout, so visibility is whatever the row's own markup says.
    Object.defineProperty(Element.prototype, "checkVisibility", {
      configurable: true,
      value(this: Element) {
        return this.getAttribute("data-hidden") !== "true";
      },
    });
    try {
      const pluginRow = root.firstElementChild as HTMLElement;

      expect(texts(findRenderedMatches(pluginRow, "title"))).toEqual(["title", "title"]);
      expect(findRenderedMatches(pluginRow, "card title title")).toEqual([]);
    } finally {
      Reflect.deleteProperty(Element.prototype, "checkVisibility");
    }
  });
});

describe("findMessageMatches", () => {
  it("collects one message's occurrences row by row, leaving other messages out", () => {
    const root = mountRoot(
      row("m1", "<p>match one</p>") +
        row("m2", "<p>match elsewhere</p>") +
        row("m1", "<p>match two, match three</p>"),
    );

    const ranges = findMessageMatches(root, "m1", "match");

    expect(ranges.map((range) => range.startContainer.textContent)).toEqual([
      "match one",
      "match two, match three",
      "match two, match three",
    ]);
  });
});
