import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes } from "mdast";

/** Find literal code even inside HTML wrappers. Math also skips links and images. */
export function markdownLiteralRanges(source: string, { skipLinks = false } = {}) {
  const ranges: { start: number; end: number }[] = [];
  // Avoid building a tree on each streaming update for ordinary prose and bare URLs.
  if (!/`|~~~| {4}|\t/.test(source) && !(skipLinks && /\][(:]|<https?:/i.test(source))) {
    return ranges;
  }
  // Disable HTML parsing so code inside <details> remains visible to the Markdown parser.
  const tree = fromMarkdown(source, {
    extensions: [{ disable: { null: ["htmlFlow", "htmlText"] } }],
  });
  function visit(node: Nodes) {
    if (
      node.type === "code" ||
      node.type === "inlineCode" ||
      (skipLinks &&
        (node.type === "link" ||
          node.type === "linkReference" ||
          node.type === "image" ||
          node.type === "imageReference" ||
          node.type === "definition"))
    ) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) ranges.push({ start, end });
    } else if ("children" in node) node.children.forEach(visit);
  }
  visit(tree);
  return ranges;
}
