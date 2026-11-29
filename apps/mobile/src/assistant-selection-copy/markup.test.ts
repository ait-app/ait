import { describe, expect, it } from "vitest";
import {
  TRAILING_CODE_LINE_BREAKS,
  markdownCopyCodeBlockDataSet,
  markdownCopyImageSourcesDataSet,
} from "./markup";

describe("markdownCopyCodeBlockDataSet", () => {
  it("marks a code block with the first word of its fence info string", () => {
    expect(markdownCopyCodeBlockDataSet("  ts title=example.ts ")).toEqual({
      paseoMarkdownTag: "pre",
      paseoMarkdownLanguage: "ts",
    });
  });

  it.each([null, undefined, "", "   "])("carries no language for %j", (language) => {
    expect(markdownCopyCodeBlockDataSet(language)).toEqual({ paseoMarkdownTag: "pre" });
  });
});

describe("markdownCopyImageSourcesDataSet", () => {
  it("encodes the display-URL to source map so the copy handler can read it back", () => {
    const sources = { "blob:preview": "assets/chart.png" };
    const dataSet = markdownCopyImageSourcesDataSet(sources);
    expect(JSON.parse(dataSet.paseoMarkdownImageSources)).toEqual(sources);
  });
});

describe("TRAILING_CODE_LINE_BREAKS", () => {
  it("strips trailing line breaks with the indentation after them, and nothing else", () => {
    expect("a\n  b\r\n\n   ".replace(TRAILING_CODE_LINE_BREAKS, "")).toBe("a\n  b");
    expect("  a  ".replace(TRAILING_CODE_LINE_BREAKS, "")).toBe("  a  ");
  });
});
