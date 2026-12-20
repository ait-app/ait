import { describe, expect, it } from "vitest";
import { fenceCode, fitsInQuote, isQuoteText, quoteText, quoteTitle } from "./text";

describe("quoteText", () => {
  it("marks the passage off between its tags", () => {
    expect(quoteText("first line\nsecond line")).toBe(
      "<quoted-text>\nfirst line\nsecond line\n</quoted-text>",
    );
  });

  it("keeps the passage as it is, blank lines and indentation included", () => {
    expect(quoteText("    if (ready) {\n\n      run();\n    }")).toBe(
      "<quoted-text>\n    if (ready) {\n\n      run();\n    }\n</quoted-text>",
    );
  });

  it("drops the blank lines a selection picks up around the passage", () => {
    expect(quoteText("\n  \nthe passage\r\n\n")).toBe("<quoted-text>\nthe passage\n</quoted-text>");
  });

  it("has nothing to quote in whitespace", () => {
    expect(quoteText(" \n\t\n")).toBe("");
  });

  it("replaces half an emoji, which the host could not read, and keeps whole ones", () => {
    expect(quoteText("ok 👍 cut \ud83d")).toBe("<quoted-text>\nok 👍 cut \ufffd\n</quoted-text>");
  });
});

describe("isQuoteText", () => {
  it("recognises what quoteText wrote", () => {
    expect(isQuoteText(quoteText("the passage"))).toBe(true);
  });

  it("takes other attachment text for what it is", () => {
    expect(isQuoteText("GitHub pull request comment\n\nLooks good.")).toBe(false);
    expect(isQuoteText("<chat-history-summary>\nearlier\n</chat-history-summary>")).toBe(false);
    expect(isQuoteText("<quoted-text>\nnever closed")).toBe(false);
  });
});

describe("fitsInQuote", () => {
  it("takes an ordinary passage", () => {
    expect(fitsInQuote("the passage")).toBe(true);
  });

  it("refuses a passage the host would reject as an attachment", () => {
    expect(fitsInQuote("x".repeat(120 * 1024))).toBe(false);
  });

  it("counts bytes as they are sent, not characters", () => {
    // 50,000 characters, three bytes each.
    expect(fitsInQuote("引".repeat(50_000))).toBe(false);
    // 50,000 characters, each escaped to two bytes.
    expect(fitsInQuote("\n".repeat(50_000))).toBe(true);
    expect(fitsInQuote("\n".repeat(62_000))).toBe(false);
  });
});

describe("quoteTitle", () => {
  it("is the first line that has words in it", () => {
    expect(quoteTitle("\n  \n  Use   the cache here.\nSecond line")).toBe("Use the cache here.");
  });

  it("cuts a long line short", () => {
    const title = quoteTitle(`${"word ".repeat(40)}end`);

    expect(title).toHaveLength(80);
    expect(title.endsWith("word…")).toBe(true);
  });

  it("never cuts through an emoji", () => {
    // The emoji takes the last place before the cut, and two UTF-16 units.
    expect(quoteTitle(`${"x".repeat(78)}👍 and more`)).toBe(`${"x".repeat(78)}👍…`);
  });

  it("is empty for a passage of whitespace", () => {
    expect(quoteTitle(" \n\t")).toBe("");
  });
});

describe("fenceCode", () => {
  it("puts the code between fences that name its language", () => {
    expect(fenceCode("# install\nnpm ci", "sh")).toBe("```sh\n# install\nnpm ci\n```");
  });

  it("leaves the fence bare for a block with no language", () => {
    expect(fenceCode("  one\n  two", null)).toBe("```\n  one\n  two\n```");
  });

  it("leaves out a language that Markdown would not accept after the fence", () => {
    expect(fenceCode("one\ntwo", "a`b")).toBe("```\none\ntwo\n```");
  });

  it("outgrows any fence inside the code", () => {
    expect(fenceCode("```ts\nlet a;\n```", "markdown")).toBe(
      "````markdown\n```ts\nlet a;\n```\n````",
    );
  });
});
