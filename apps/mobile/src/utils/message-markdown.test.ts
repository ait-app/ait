import { describe, expect, it } from "vitest";
import { hasMessageMarkdown } from "./message-markdown";

describe("sent user message formatting", () => {
  it.each([
    "# 标题",
    "使用**“预览”**查看。",
    "请执行 `npm test`",
    "- [x] done",
    "1. first",
    "> quote",
    "~~old~~",
    "[文档](https://docs.dev)",
    "**see** https://a.io/path[1]?ids[]=a*b*c",
    "| A | B |\n|---|---|\n| a | b |",
    "```xml\n<system-reminder>example</system-reminder>\n```",
    "$x^2$",
    String.raw`读取 $PATH，再计算 \(n_i\)`,
    "变量\\(w_i\\)和\\(n_i\\)",
    "\\[\nn_i = \\min(w_i, \\lambda)\n\\]",
    "||hidden||",
  ])("uses Markdown for %s", (text) => {
    expect(hasMessageMarkdown(text)).toBe(true);
  });

  it.each([
    "first line\nsecond line",
    "see src/my_file.ts and https://a.io/b?q=2#hello",
    "https://a.io/path[1]?ids[]=a*b*c",
    "read https://a.io/b.",
    "<config>ok</config>",
    "a * b",
    "Cost: $12.50.",
    "Use $PATH and $HOME",
    "an unfinished \\(x",
  ])("keeps plain text and URL chips for %s", (text) => {
    expect(hasMessageMarkdown(text)).toBe(false);
  });
});
