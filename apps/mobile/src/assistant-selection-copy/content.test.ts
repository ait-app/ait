/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAssistantSelectionClipboardContent,
  selectedAssistantCodeLines,
} from "./content.web";

// jsdom has no CSS.escape; the transcript lookup only needs ids escaped for a selector.
beforeEach(() => {
  if (typeof globalThis.CSS?.escape !== "function") {
    vi.stubGlobal("CSS", {
      escape: (value: string) => value.replace(/["\\]/g, "\\$&"),
    });
  }
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const MARKER = '<span data-paseo-markdown-ignore="true" data-paseo-markdown-list-marker="true">';

function mountMessage(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = `<div data-testid="assistant-message">${html}</div>`;
  document.body.append(host);
  return host.firstElementChild as HTMLElement;
}

function mountProse(): HTMLElement {
  return mountMessage(
    [
      '<div data-paseo-markdown-tag="p">Prefix <span data-paseo-markdown-tag="strong">bold text</span> and <span data-paseo-markdown-tag="code">inline code</span> suffix.</div>',
      '<div data-paseo-markdown-tag="ul">',
      `<div data-paseo-markdown-tag="li">${MARKER}•</span><div><span>First bullet text</span></div></div>`,
      `<div data-paseo-markdown-tag="li">${MARKER}•</span><div><span>Second bullet text</span></div></div>`,
      "</div>",
      '<div data-paseo-markdown-tag="pre" data-paseo-markdown-language="ts"><span data-paseo-markdown-tag="code">const answer = true;</span></div>',
    ].join(""),
  );
}

function codeBlock(language: string | null): string {
  return [
    `<div data-paseo-markdown-tag="pre"${language === null ? "" : ` data-paseo-markdown-language="${language}"`}>`,
    '<span data-paseo-markdown-tag="code">',
    "<span>const</span><span> answer</span><span> = 1;</span>",
    "<span>\n</span>",
    "<span>  if</span><span> (answer)</span><span> {</span>",
    "<span>\n</span>",
    "<span>    doThing();</span>",
    "</span>",
    '<div data-paseo-markdown-ignore="true"><span>Copy</span></div>',
    "</div>",
  ].join("");
}

function mountCode(language: string | null = "typescript"): HTMLElement {
  return mountMessage(
    [
      '<div data-paseo-markdown-tag="p"><span>Before the block.</span></div>',
      codeBlock(language),
      '<div data-paseo-markdown-tag="p"><span>After the block.</span></div>',
    ].join(""),
  );
}

/** A scroll container with one row per Markdown block, as the web transcript renders it. */
function mountTranscript(messages: { messageId: string; blocks: string[] }[]): HTMLElement {
  const transcript = document.createElement("div");
  transcript.setAttribute("data-testid", "agent-chat-scroll");
  for (const { messageId, blocks } of messages) {
    for (const block of blocks) {
      const row = document.createElement("div");
      row.setAttribute("data-message-id", messageId);
      row.innerHTML = `<div data-testid="assistant-message">${block}</div>`;
      transcript.append(row);
    }
  }
  document.body.append(transcript);
  return transcript;
}

function paragraph(text: string): string {
  return `<div data-paseo-markdown-tag="p">${text}</div>`;
}

function one<T extends Element = HTMLElement>(root: ParentNode, selector: string, index = 0): T {
  const element = root.querySelectorAll<T>(selector).item(index);
  if (!element) throw new Error(`Missing ${selector}[${index}]`);
  return element;
}

/** The only text node under `root` whose content is exactly `text`. */
function text(root: Node, content: string, index = 0): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const matches: Text[] = [];
  while (walker.nextNode()) {
    if (walker.currentNode.textContent === content) matches.push(walker.currentNode as Text);
  }
  const match = matches[index];
  if (!match) throw new Error(`Missing text node "${content}"[${index}]`);
  return match;
}

function copy(range: Range) {
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return createAssistantSelectionClipboardContent(selection);
}

function copyBetween(start: [Node, number], end: [Node, number]) {
  const range = document.createRange();
  range.setStart(start[0], start[1]);
  range.setEnd(end[0], end[1]);
  return copy(range);
}

function copyContents(node: Node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  return copy(range);
}

function copyTexts(root: Node, startText: string, endText: string) {
  return copyBetween([text(root, startText), 0], [text(root, endText), endText.length]);
}

describe("selections the copy handler leaves to the browser", () => {
  it("ignores a missing selection, a collapsed one and one outside assistant Markdown", () => {
    expect(createAssistantSelectionClipboardContent(null)).toBeNull();

    const message = mountProse();
    const bold = text(message, "bold text");
    expect(copyBetween([bold, 2], [bold, 2])).toBeNull();

    const outside = document.createElement("span");
    outside.textContent = "outside";
    document.body.append(outside);
    expect(copyContents(outside)).toBeNull();
  });

  it("ignores a selection that reaches from one assistant message into another", () => {
    const transcript = mountTranscript([
      { messageId: "message-1", blocks: [paragraph("First paragraph.")] },
      { messageId: "message-2", blocks: [paragraph("Reply paragraph.")] },
    ]);
    expect(
      copyBetween(
        [text(transcript, "First paragraph."), 0],
        [text(transcript, "Reply paragraph."), 5],
      ),
    ).toBeNull();
  });

  it("ignores block rows that sit outside a transcript", () => {
    const transcript = mountTranscript([
      { messageId: "message-1", blocks: [paragraph("First paragraph."), paragraph("Second.")] },
    ]);
    document.body.append(...transcript.children);
    transcript.remove();
    expect(
      copyBetween(
        [text(document.body, "First paragraph."), 0],
        [text(document.body, "Second."), 7],
      ),
    ).toBeNull();
  });

  it("ignores a selection that only covers a code block's hover Copy button", () => {
    const message = mountCode();
    expect(copyTexts(message, "Copy", "Copy")).toBeNull();
  });
});

describe("prose selections", () => {
  it("serializes a whole message with its inline syntax, list and fenced code", () => {
    const content = copyContents(mountProse());
    expect(content?.plainText).toBe(
      [
        "Prefix **bold text** and `inline code` suffix.",
        "",
        "- First bullet text",
        "- Second bullet text",
        "",
        "```ts",
        "const answer = true;",
        "```",
      ].join("\n"),
    );
    // Rich targets get one line per item rather than nested list markup.
    expect(content?.html).toContain("<div>- First bullet text</div>");
    expect(content?.html).toContain("<div>- Second bullet text</div>");
    expect(content?.html).not.toContain("<ul>");
    expect(content?.html).not.toContain("<li>");
  });

  it("copies part of a bold run as plain text", () => {
    const bold = text(mountProse(), "bold text");
    const content = copyBetween([bold, 1], [bold, 4]);
    expect(content?.plainText).toBe("old");
    expect(content?.html).not.toContain("<strong>");
  });

  it.each(["strong", "em", "s", "h2", "blockquote"])(
    "drops the %s syntax when the selection stays inside the element",
    (tag) => {
      const message = mountProse();
      one(message, '[data-paseo-markdown-tag="strong"]').setAttribute(
        "data-paseo-markdown-tag",
        tag,
      );
      const content = copyContents(text(message, "bold text"));
      expect(content?.plainText).toBe("bold text");
      expect(content?.html).not.toContain(`<${tag}>`);
    },
  );

  it("keeps a fully selected inline node and unformats the partial one at the other edge", () => {
    const message = mountProse();
    expect(
      copyBetween([text(message, "bold text"), 0], [text(message, "inline code"), 6])?.plainText,
    ).toBe("**bold text** and inline");
  });

  it("renders strikethrough with GFM tildes", () => {
    const message = mountMessage(
      paragraph('Keep <span data-paseo-markdown-tag="s">old plan</span> new plan'),
    );
    expect(copyContents(message)?.plainText).toBe("Keep ~~old plan~~ new plan");
  });

  it("copies a selection across the block rows of one message", () => {
    const transcript = mountTranscript([
      {
        messageId: 'message "1"',
        blocks: [
          paragraph("First paragraph."),
          paragraph("Middle."),
          paragraph("Third paragraph."),
        ],
      },
    ]);
    expect(
      copyBetween(
        [text(transcript, "First paragraph."), 6],
        [text(transcript, "Third paragraph."), 5],
      )?.plainText,
    ).toBe("paragraph.\n\nMiddle.\n\nThird");
  });

  it("reads a message group only from the transcript the selection is in", () => {
    // A retained inactive panel renders the same message id a second time.
    mountTranscript([{ messageId: "message-1", blocks: [paragraph("Stale copy.")] }]);
    const transcript = mountTranscript([
      { messageId: "message-1", blocks: [paragraph("First paragraph."), paragraph("Second one.")] },
    ]);
    expect(
      copyBetween([text(transcript, "First paragraph."), 0], [text(transcript, "Second one."), 6])
        ?.plainText,
    ).toBe("First paragraph.\n\nSecond");
  });

  it("unwraps a partly selected link and keeps a fully selected one", () => {
    const message = mountMessage(
      '<p>See <a href="https://example.test/docs">the docs</a> for more.</p>',
    );
    const link = text(message, "the docs");
    expect(copyBetween([link, 4], [link, 8])?.plainText).toBe("docs");
    expect(copyContents(message)?.plainText).toBe(
      "See [the docs](https://example.test/docs) for more.",
    );
  });
});

describe("list selections", () => {
  it("copies item text without a bullet when the marker is not selected", () => {
    const message = mountProse();
    const content = copyContents(text(message, "First bullet text"));
    expect(content?.plainText).toBe("First bullet text");
    expect(content?.html).toContain("<p>First bullet text</p>");
    expect(content?.html).not.toContain("<li>");
  });

  it("keeps the bullet when the marker is part of the selection", () => {
    const message = mountProse();
    expect(copyContents(one(message, '[data-paseo-markdown-tag="li"]'))?.plainText).toBe(
      "- First bullet text",
    );
    expect(
      copyBetween([text(message, "•"), 0], [text(message, "First bullet text"), 5])?.plainText,
    ).toBe("- First");
  });

  it("does not invent a bullet for a drag that starts after the marker", () => {
    const message = mountProse();
    expect(
      copyBetween([text(message, "•"), 1], [text(message, "First bullet text"), 17])?.plainText,
    ).toBe("First bullet text");
  });

  it("keeps every marker a multi-item drag crosses", () => {
    const message = mountProse();
    expect(
      copyBetween([text(message, "•"), 0], [text(message, "Second bullet text"), 6])?.plainText,
    ).toBe("- First bullet text\n- Second");
    // Starting mid-item drops the first bullet but keeps the one the drag crossed.
    expect(
      copyBetween(
        [text(message, "First bullet text"), 6],
        [text(message, "Second bullet text"), 18],
      )?.plainText,
    ).toBe("bullet text\n\n- Second bullet text");
  });

  it("keeps an ordered item's own number when the drag starts mid-list", () => {
    const message = mountMessage(
      [
        '<div data-paseo-markdown-tag="ol" data-paseo-markdown-list-start="5">',
        `<div data-paseo-markdown-tag="li">${MARKER}5.</span><div><span>Fifth</span></div></div>`,
        `<div data-paseo-markdown-tag="li">${MARKER}6.</span><div><span>Sixth</span></div></div>`,
        "</div>",
      ].join(""),
    );
    const content = copyBetween([text(message, "6."), 0], [text(message, "Sixth"), 5]);
    expect(content?.plainText).toBe("6. Sixth");
    expect(content?.html).toContain("<div>6. Sixth</div>");
  });

  it("numbers the item after a nested code block correctly", () => {
    const message = mountMessage(
      [
        '<div data-paseo-markdown-tag="ol" data-paseo-markdown-list-start="1">',
        `<div data-paseo-markdown-tag="li">${MARKER}1.</span>`,
        "<div><div><span>Install it:</span></div>",
        '<div data-paseo-markdown-tag="pre" data-paseo-markdown-language="sh">',
        '<div data-paseo-markdown-tag="code"><span>brew install foo</span></div>',
        '<button data-paseo-markdown-ignore="true">Copy</button>',
        "</div></div></div>",
        `<div data-paseo-markdown-tag="li">${MARKER}2.</span><div><div><span>Done.</span></div></div></div>`,
        "</div>",
      ].join(""),
    );
    const content = copyTexts(message, "Install it:", "Done.");
    expect(content?.plainText).toBe("Install it:\n\n```sh\nbrew install foo\n```\n\n2. Done.");
    expect(content?.html).toContain("<div>2. Done.</div>");
  });

  it("indents a nested list under a fully selected outer item", () => {
    const message = mountMessage(
      [
        '<div data-paseo-markdown-tag="ul">',
        `<div data-paseo-markdown-tag="li">${MARKER}•</span><div><span>Outer text</span>`,
        '<div data-paseo-markdown-tag="ul">',
        `<div data-paseo-markdown-tag="li">${MARKER}•</span><div><span>Inner text</span></div></div>`,
        "</div></div></div>",
        "</div>",
      ].join(""),
    );
    expect(
      copyBetween([text(message, "•", 0), 0], [text(message, "Inner text"), 10])?.plainText,
    ).toBe("- Outer text\n    - Inner text");
  });

  it("keeps the paragraph break of a loose item in both halves", () => {
    const message = mountMessage(
      [
        '<div data-paseo-markdown-tag="ul"><div data-paseo-markdown-tag="li">',
        paragraph("First paragraph"),
        paragraph("Second paragraph"),
        "</div></div>",
      ].join(""),
    );
    const content = copyContents(one(message, '[data-paseo-markdown-tag="li"]'));
    expect(content?.plainText).toBe("- First paragraph\n\n    Second paragraph");
    expect(content?.html).toMatch(/<div>-\s*First paragraph\s*<br><br>Second paragraph\s*<\/div>/);
  });

  it("copies semantic ordered lists with their original numbers", () => {
    const message = mountMessage('<ol start="3"><li>Third item</li><li>Fourth item</li></ol>');
    const content = copyContents(one(message, "ol"));
    expect(content?.plainText).toBe("3. Third item\n4. Fourth item");
    expect(content?.html).toContain("<div>3. Third item</div>");
    expect(content?.html).toContain("<div>4. Fourth item</div>");
  });

  it("leaves the number off a semantic item whose text alone is selected", () => {
    const message = mountMessage("<ol><li>Only item</li></ol>");
    expect(copyContents(text(message, "Only item"))?.plainText).toBe("Only item");
    // Anchored on the item itself, at its start, the marker is inside the selection.
    const item = one(message, "li");
    expect(copyBetween([item, 0], [item, 1])?.plainText).toBe("1. Only item");
  });
});

describe("code selections", () => {
  it("copies part of a line with no inline or fenced delimiter", () => {
    const message = mountProse();
    const code = text(message, "const answer = true;");
    const content = copyBetween([code, 6], [code, 12]);
    expect(content?.plainText).toBe("answer");
    expect(content?.html).toBe('<meta charset="utf-8">answer');
  });

  it("copies inline code without backticks or Markdown escaping", () => {
    const message = mountMessage("<p>Run <code>apply_patch</code> now.</p>");
    expect(copyContents(text(message, "apply_patch"))?.plainText).toBe("apply_patch");
  });

  it("keeps line breaks and indentation, as a block in the html half", () => {
    const content = copyTexts(mountCode(), "const", " {");
    expect(content?.plainText).toBe("const answer = 1;\n  if (answer) {");
    expect(content?.html).toBe(
      '<meta charset="utf-8"><pre><code class="language-typescript">const answer = 1;\n  if (answer) {</code></pre>',
    );
  });

  it("omits the language class for a fence with no info string", () => {
    expect(copyTexts(mountCode(null), "const", " {")?.html).toBe(
      '<meta charset="utf-8"><pre><code>const answer = 1;\n  if (answer) {</code></pre>',
    );
  });

  it("drops a trailing line break and the indentation swept in after it", () => {
    const message = mountCode();
    expect(copyBetween([text(message, " = 1;"), 1], [text(message, "\n", 0), 1])?.plainText).toBe(
      "= 1;",
    );
    expect(copyBetween([text(message, "const"), 0], [text(message, "  if"), 2])?.plainText).toBe(
      "const answer = 1;",
    );
    expect(copyBetween([text(message, "const"), 0], [text(message, "  if"), 4])?.plainText).toBe(
      "const answer = 1;\n  if",
    );
  });

  it("leaves the hover Copy button out of code selected through the end of the block", () => {
    const content = copyTexts(mountCode(), " answer", "Copy");
    expect(content?.plainText).toBe(" answer = 1;\n  if (answer) {\n    doThing();");
  });

  it("copies the whole block as bare code while the selection stays inside it", () => {
    const message = mountCode();
    expect(
      copyContents(one(message, '[data-paseo-markdown-tag="pre"] [data-paseo-markdown-tag="code"]'))
        ?.plainText,
    ).toBe("const answer = 1;\n  if (answer) {\n    doThing();");
  });

  it("treats a drag anchored at the edge of a neighbouring block as inside the code", () => {
    const message = mountCode();
    const expected = "const answer = 1;\n  if (answer) {\n    doThing();";
    expect(
      copyBetween([text(message, "Before the block."), 17], [text(message, "    doThing();"), 14])
        ?.plainText,
    ).toBe(expected);
    expect(
      copyBetween([text(message, "const"), 0], [text(message, "After the block."), 0])?.plainText,
    ).toBe(expected);
  });

  it("does the same when the neighbouring block is another row of the message", () => {
    const transcript = mountTranscript([
      { messageId: "message-1", blocks: [paragraph("Run this:"), codeBlock("typescript")] },
    ]);
    expect(
      copyBetween([text(transcript, "Run this:"), 9], [text(transcript, "    doThing();"), 14])
        ?.plainText,
    ).toBe("const answer = 1;\n  if (answer) {\n    doThing();");
  });

  it("keeps the fence when the selection also takes content outside the block", () => {
    expect(copyTexts(mountCode(), "const", "After the block.")?.plainText).toBe(
      "```typescript\nconst answer = 1;\n  if (answer) {\n    doThing();\n```\n\nAfter the block.",
    );
  });
});

describe("selectedAssistantCodeLines", () => {
  function codeLines(start: [Node, number], end: [Node, number]) {
    copyBetween(start, end);
    return selectedAssistantCodeLines(window.getSelection());
  }

  it("gives lines selected inside a fenced block with the block's language", () => {
    const message = mountCode();
    expect(codeLines([text(message, "const"), 0], [text(message, " {"), 2])).toEqual({
      code: "const answer = 1;\n  if (answer) {",
      language: "typescript",
    });
  });

  it("has no language for a fence with no info string", () => {
    const message = mountCode(null);
    expect(codeLines([text(message, "const"), 0], [text(message, " {"), 2])?.language).toBeNull();
  });

  it("has nothing for part of one line, which is not a block", () => {
    const message = mountCode();
    expect(codeLines([text(message, "const"), 0], [text(message, " = 1;"), 5])).toBeNull();
  });

  it("has nothing for inline code", () => {
    const message = mountMessage("<p>Run <code>apply_patch</code> now.</p>");
    const code = text(message, "apply_patch");
    expect(codeLines([code, 0], [code, 11])).toBeNull();
  });

  it("has nothing once the selection takes content outside the block, which keeps its fence", () => {
    const message = mountCode();
    expect(
      codeLines([text(message, "const"), 0], [text(message, "After the block."), 16]),
    ).toBeNull();
  });

  it("has nothing outside an assistant message", () => {
    expect(selectedAssistantCodeLines(null)).toBeNull();
  });
});

describe("image selections", () => {
  const frame = (inner: string) =>
    `<div data-paseo-markdown-tag="img" data-paseo-markdown-src="https://example.test/chart.png" data-paseo-markdown-alt="chart">${inner}</div>`;

  it("copies an image as Markdown from the frame's source and alt", () => {
    const message = mountMessage(
      frame('<div><div><img src="blob:https://example.test/preview" alt=""></div></div>'),
    );
    expect(copyContents(one(message, "img").parentElement!)?.plainText).toBe(
      "![chart](https://example.test/chart.png)",
    );
  });

  it("copies a workspace image path instead of its temporary display URL", () => {
    const message = mountMessage('<div><img src="blob:preview" alt="chart"></div>');
    message.firstElementChild!.setAttribute(
      "data-paseo-markdown-image-sources",
      JSON.stringify({ "blob:preview": "assets/chart.png" }),
    );
    const range = document.createRange();
    range.selectNode(one(message, "img"));
    expect(copy(range)?.plainText).toBe("![chart](assets/chart.png)");
  });

  it("falls back to the rendered URL for an image with no recorded source", () => {
    const message = mountMessage('<p>Chart: <img src="https://example.test/a.png"></p>');
    expect(copyContents(message)?.plainText).toBe("Chart: ![](https://example.test/a.png)");
  });

  it("leaves out an image when the drag starts in the gap below it", () => {
    const transcript = mountTranscript([
      {
        messageId: "message-1",
        blocks: [
          paragraph("Before the image."),
          frame('<div><div></div><img src="blob:https://example.test/preview" alt=""></div>'),
          paragraph("After the image."),
        ],
      },
    ]);
    const layer = one(transcript, '[data-paseo-markdown-tag="img"]').firstElementChild!
      .firstElementChild!;
    expect(copyBetween([layer, 0], [text(transcript, "After the image."), 9])?.plainText).toBe(
      "After the",
    );
  });

  it("keeps a failed image when the selection starts in its error text", () => {
    const transcript = mountTranscript([
      {
        messageId: "message-1",
        blocks: [frame("<div>Image failed to load</div>"), paragraph("After the image.")],
      },
    ]);
    expect(
      copyBetween(
        [text(transcript, "Image failed to load"), 6],
        [text(transcript, "After the image."), 9],
      )?.plainText,
    ).toBe("![chart](https://example.test/chart.png)\n\nAfter the");
  });

  it("keeps an image that sits between the selection start and a code block", () => {
    const message = mountCode();
    one(message, '[data-paseo-markdown-tag="pre"]').insertAdjacentHTML(
      "beforebegin",
      paragraph(frame('<img src="blob:https://example.test/preview" alt="">')),
    );
    expect(
      copyBetween([text(message, "Before the block."), 17], [text(message, "    doThing();"), 14])
        ?.plainText,
    ).toBe(
      "![chart](https://example.test/chart.png)\n\n```typescript\nconst answer = 1;\n  if (answer) {\n    doThing();\n```",
    );
  });
});

describe("table selections", () => {
  const table = [
    "<table>",
    '<thead><tr><th>Name</th><th style="text-align: right">Count</th></tr></thead>',
    '<tbody><tr><td>a|b</td><td style="text-align: right">2</td></tr><tr><td>c</td><td style="text-align: right">3</td></tr></tbody>',
    "</table>",
  ].join("");

  it("copies a whole table as GFM with alignment and escaped pipes", () => {
    const content = copyContents(mountMessage(table));
    expect(content?.plainText).toBe(
      ["| Name | Count |", "| --- | --: |", "| a\\|b | 2 |", "| c | 3 |"].join("\n"),
    );
    expect(content?.html).toContain("<table>");
  });

  it("copies cells selected without the header row as separated text, not a table", () => {
    const message = mountMessage(table);
    const content = copyBetween([text(message, "a|b"), 0], [text(message, "3"), 1]);
    expect(content?.plainText).toMatch(/^a\|b\s+2\s+c\s+3$/);
    expect(content?.html).not.toContain("<table>");
  });
});
