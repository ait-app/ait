import { describe, expect, it } from "vitest";
import { draftMarks, messageMarkdownMarks } from "./message-markdown";

function tokens(text: string) {
  return draftMarks(text).map(({ kind, start, end }) => [kind, text.slice(start, end)]);
}

describe("chat Markdown source ranges", () => {
  it("marks the original delimiters when Chinese punctuation touches bold text", () => {
    expect(tokens("使用**“预览”**查看。**注意：**这里")).toEqual([
      ["emphasis", "**“预览”**"],
      ["emphasis", "**注意：**"],
    ]);
  });

  it("keeps bracketed paths and query values in the URL", () => {
    const url = "https://a.io/path[1]?ids[]=a*b*c";
    expect(messageMarkdownMarks(url)).toEqual([]);
    expect(tokens(`**see** ${url} and \`code\``)).toEqual([
      ["emphasis", "**see**"],
      ["url", url],
      ["code", "`code`"],
    ]);
  });

  it("keeps offsets in the original text, including emoji, nested marks and CJK", () => {
    expect(tokens("# 你好 **世界**\n\n🎉 **重要** 与 *斜体*、~~旧~~ 和 `code`")).toEqual([
      ["heading", "# 你好 **世界**"],
      ["emphasis", "**重要**"],
      ["emphasis", "*斜体*"],
      ["emphasis", "~~旧~~"],
      ["code", "`code`"],
    ]);
  });

  it("marks lists, tasks, quotes and table delimiters", () => {
    expect(tokens("> 1. first\n\n- [x] done")).toEqual([
      ["marker", ">"],
      ["marker", "1."],
      ["marker", "-"],
      ["marker", "[x]"],
    ]);
    expect(tokens("| A | B |\n|---|---|\n| a | b |")).toContainEqual(["marker", "|"]);
  });

  it("keeps Markdown destinations and URLs in code out of bare link chips", () => {
    const code = "```md\n**raw** https://test.dev\n```";
    expect(tokens(`[文档](https://docs.dev) https://a.dev。\n\n${code}`)).toEqual([
      ["link", "[文档](https://docs.dev)"],
      ["url", "https://a.dev"],
      ["code", code],
    ]);
  });

  it("leaves ordinary text, file names and bare URLs on the plain message path", () => {
    expect(messageMarkdownMarks("see src/my_file.ts and https://a.io/b?q=2#hello")).toEqual([]);
    expect(tokens("read https://a.io/b.")).toEqual([["url", "https://a.io/b"]]);
  });

  it("limits work during large pastes without limiting the final renderer", () => {
    const text = "# Title\n" + "a".repeat(40_000);
    expect(draftMarks(text)).toEqual([]);
    expect(messageMarkdownMarks(text)).toEqual([{ kind: "heading", start: 0, end: 7 }]);
  });
});
