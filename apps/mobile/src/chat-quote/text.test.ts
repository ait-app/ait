import { describe, expect, it } from "vitest";
import { appendQuote, fenceCode, formatQuote } from "./text";

describe("formatQuote", () => {
  it("marks every line of the passage", () => {
    expect(formatQuote("first line\nsecond line")).toBe("> first line\n> second line");
  });

  it("keeps a blank line inside the quote", () => {
    expect(formatQuote("one paragraph\n\nanother")).toBe("> one paragraph\n>\n> another");
  });

  it("keeps the indentation of code, including on the first line", () => {
    expect(formatQuote("    if (ready) {\n      run();\n    }")).toBe(
      ">     if (ready) {\n>       run();\n>     }",
    );
  });

  it("drops the blank lines a selection picks up around the passage", () => {
    expect(formatQuote("\n  \nthe passage\r\n\n")).toBe("> the passage");
  });

  it("has nothing to quote in whitespace", () => {
    expect(formatQuote(" \n\t\n")).toBe("");
  });
});

describe("appendQuote", () => {
  it("starts an empty draft with the quote and leaves room for the reply", () => {
    expect(appendQuote("", "the passage")).toBe("> the passage\n\n");
  });

  it("adds the quote under what is already written", () => {
    expect(appendQuote("About this part:", "the passage")).toBe(
      "About this part:\n\n> the passage\n\n",
    );
  });

  it("separates a second quote from the reply to the first", () => {
    const afterFirst = `${appendQuote("", "first")}No, because of X.\n`;

    expect(appendQuote(afterFirst, "second")).toBe("> first\n\nNo, because of X.\n\n> second\n\n");
  });

  it("leaves the draft alone when there is nothing to quote", () => {
    expect(appendQuote("half a thought ", "\n")).toBe("half a thought ");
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

  it("stays a block of code once quoted", () => {
    expect(appendQuote("", fenceCode("# install\n\nnpm ci", "sh"))).toBe(
      "> ```sh\n> # install\n>\n> npm ci\n> ```\n\n",
    );
  });
});
