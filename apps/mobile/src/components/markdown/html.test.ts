import { describe, expect, it } from "vitest";
import { normalizeMarkdownHtml } from "./html";

describe("normalizeMarkdownHtml", () => {
  it("keeps tags inside inline code literal while converting the ones around it", () => {
    expect(normalizeMarkdownHtml("<div>\n`<b>x</b>` and <b>y</b>\n</div>")).toBe(
      "\n`<b>x</b>` and **y**\n",
    );
  });

  it("escapes characters a Markdown link or image destination cannot hold", () => {
    expect(normalizeMarkdownHtml('See <a href="https://x.com/a<b">link</a>.')).toBe(
      "See [link](<https://x.com/a%3Cb>).",
    );
    expect(normalizeMarkdownHtml('<img src="pic\nture.png" alt="[a]">')).toBe(
      "![\\[a\\]](<pic%0Ature.png>)",
    );
  });

  it("fences HTML code with more backticks than it contains, padding a leading one", () => {
    expect(normalizeMarkdownHtml("Use <code>a`b</code> here")).toBe("Use ``a`b`` here");
    expect(normalizeMarkdownHtml("Use <code>`tick</code> here")).toBe("Use `` `tick `` here");
  });

  it("turns a line break into a hard break and drops a stray closing one", () => {
    expect(normalizeMarkdownHtml("line<br>next</br>end")).toBe("line  \nnextend");
  });

  it("bolds a summary that never closes", () => {
    expect(normalizeMarkdownHtml("<summary>Title")).toBe("**Title");
  });
});
