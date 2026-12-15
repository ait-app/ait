import { parseMarkdown } from "react-native-enriched-markdown/src/web/parseMarkdown";
import type { ASTNode } from "react-native-enriched-markdown/src/web/types";
import { describe, expect, it } from "vitest";
import { darkTheme, lightTheme } from "@/styles/theme";
import { prepareMarkdownSource } from "./source";
import { createMarkdownStyles } from "./styles";
import { TAI_MATH_ANSWER, TAI_P95_FORMULA } from "./math-fixture";

function mathNodes(node: ASTNode): ASTNode[] {
  return [
    ...(node.type.startsWith("LatexMath") ? [node] : []),
    ...(node.children?.flatMap(mathNodes) ?? []),
  ];
}

async function parse(source: string) {
  return parseMarkdown(prepareMarkdownSource(source).render(), { latexMath: true });
}

describe("shared Markdown math", () => {
  it.each([
    [String.raw`\(0<x>1\)`, "0<x>1"],
    [String.raw`\[0<i>1\]`, "0<i>1"],
    [String.raw`\(\text{<tag>}\)`, String.raw`\text{<tag>}`],
    ["$x<y>z$", "x<y>z"],
    ["$$0<b>1$$", "0<b>1"],
  ])("preserves the complete expression in %s before HTML conversion", async (source, formula) => {
    const tree = await parse(`<strong>Check</strong> ${source}`);
    const math = mathNodes(tree);
    expect(math).toHaveLength(1);
    expect(math[0].children?.[0].content).toBe(formula);
    expect(tree.children?.[0].children?.[0].type).toBe("Strong");
  });

  it.each([
    [String.raw`读取 $PATH，再计算 \(n_i\)`, "n_i"],
    [String.raw`Use $PATH then \(\lambda\)`, String.raw`\lambda`],
    [String.raw`Use $PATH then \[x^2\]`, "x^2"],
    [String.raw`Use $PATH or $HOME then \(x\)`, "x"],
    [String.raw`Use $PATH or $HOME then \(\lambda\)`, String.raw`\lambda`],
  ])("keeps literal dollar names separate from math in %s", async (source, formula) => {
    const tree = await parse(source);
    expect(tree.children?.[0].children?.[0].content).toContain("$PATH");
    expect(mathNodes(tree).map((node) => node.children?.[0].content)).toEqual([formula]);
  });

  it("keeps HTML code literal and formats the expression after it", async () => {
    const source = String.raw`<code>\(example\)</code> and \(0<i>1\)`;
    const tree = await parse(source);
    expect(tree.children?.[0].children?.[0].children?.[0].content).toBe(String.raw`\(example\)`);
    expect(mathNodes(tree)[0].children?.[0].content).toBe("0<i>1");
  });

  it("parses five inline variables and four display equations with TeX delimiters", async () => {
    const source = String.raw`比较\(w_i\)和\(n_i\)，令 \(\lambda\)、\(W\) 和 \(N\) 为参数。

\[
\mathrm{TPM} \propto \frac{\sum_i n_i}{\max_i n_i}
\]

\[\sum_i \min(w_i, \lambda) = N\]

\[n_i = \min(w_i, \lambda)\]

\[0 \le n_i \le w_i\]`;
    const math = mathNodes(await parse(source));
    expect(math.map((node) => node.type)).toEqual([
      ...Array(5).fill("LatexMathInline"),
      ...Array(4).fill("LatexMathDisplay"),
    ]);
    expect(math[0].children?.[0].content).toBe("w_i");
    expect(math[5].children?.[0].content?.trim()).toBe(
      String.raw`\mathrm{TPM} \propto \frac{\sum_i n_i}{\max_i n_i}`,
    );
    expect(math[7].children?.[0].content).toBe(String.raw`n_i = \min(w_i, \lambda)`);
  });

  it("keeps code, escaped delimiters, currency and dollar math intact alongside TeX", async () => {
    const original = [
      "`\\(code\\)` and ``\\[more\\]``",
      "```tex\n\\[x^2\\]\n```",
      "~~~\n\\(y\\)\n~~~",
      "    \\(indented\\)",
      String.raw`\\(literal\\) and \\[literal\\]`,
      String.raw`Cost: \$5.00 and $12.50. $x^2$ and $$y^2$$`,
    ].join("\n\n");
    const source = original + String.raw` and \(n_i\).`;
    expect(prepareMarkdownSource(source).render()).toBe(original + " and $n_i$.");
    expect(mathNodes(await parse(source)).map((node) => node.type)).toEqual([
      "LatexMathInline",
      "LatexMathDisplay",
      "LatexMathInline",
    ]);
  });

  it.each([
    String.raw`before \(half`,
    String.raw`\[open \(mismatched\]`,
    String.raw`\( \) \[\]`,
    String.raw`\(\$5`,
    "before \\(one\n\ntwo\\)",
    "\\(a `code` b\\)",
    String.raw`[doc](https://example.com/foo\(bar\))`,
  ])("leaves literal or incomplete delimiters alone in %s", (source) => {
    expect(prepareMarkdownSource(source).render()).toBe(source);
  });

  it("does not let prices, numeric math or an escaped dollar swallow a later formula", async () => {
    const source = String.raw`Cost: $12.50. \(w_i\) and $2+2$ then \(\$5\).`;
    expect(prepareMarkdownSource(source).render()).toBe(
      String.raw`Cost: $12.50. $w_i$ and $2+2$ then $\$5$.`,
    );
    expect(mathNodes(await parse(source))).toHaveLength(3);
  });

  it("preserves the Tai p95 expression through source adaptation and parses display/inline math", async () => {
    const source = TAI_MATH_ANSWER;
    expect(prepareMarkdownSource(source).render()).toBe(source);
    const math = mathNodes(await parse(source));
    expect(math.map((node) => node.type)).toEqual(["LatexMathDisplay", "LatexMathInline"]);
    expect(JSON.stringify(math)).toContain(String.raw`\\text{sorted}`);
  });

  it("leaves inline/fenced code, escaped currency and an unclosed formula as text", async () => {
    for (const source of [
      "`$n=20$`\n\n```tex\n$$x^2$$\n```",
      String.raw`Cost: \$5.00 and \$10.00.`,
      "Cost: $12.50.",
      `Before\n\n$$${TAI_P95_FORMULA}`,
    ]) {
      expect(mathNodes(await parse(source)), source).toEqual([]);
    }
  });

  it.each([lightTheme, darkTheme])("uses the prose theme size, color and block gap", (theme) => {
    for (const compact of [false, true]) {
      const { markdownStyle: style } = createMarkdownStyles(theme, { compact, blockGap: 12 });
      expect(style.math?.fontSize).toBe(style.paragraph?.fontSize);
      expect(style.math?.color).toBe(theme.colors.foreground);
      expect(style.inlineMath?.color).toBe(theme.colors.foreground);
      expect(style.math?.marginBottom).toBe(12);
    }
  });
});
