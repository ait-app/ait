import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes } from "mdast";

const reference = /(?:https?:\/\/|www\.)[^\s<>()]+|(?:#[1-9]\d{0,9}|[a-f\d]{7,40})(?![\w/-])/gi;

export function repositoryUrl(url: string) {
  return url.match(/^(https:\/\/[\w.:-]+\/[\w.-]+\/[\w.-]+)\/(?:issues|pull)\/\d+$/)?.[1];
}

export function itemNumber(repository: string, url: string) {
  if (!url.startsWith(repository + "/")) return;
  const value = url.slice(repository.length).match(/^\/(?:issues|pull)\/([1-9]\d{0,9})\/?$/);
  return value ? Number(value[1]) : undefined;
}

// Operate on source offsets so escapes, fences, existing links and inline code survive.
export function linkReferences(text: string, repository?: string) {
  if (!repository || !/#[1-9]|[0-9a-f]{7}/i.test(text)) return text;
  const base = repository;
  const chunks: string[] = [];
  let cursor = 0;
  function visit(node: Nodes) {
    if (node.type === "link" || node.type === "linkReference") return;
    if ("children" in node) {
      node.children.forEach(visit);
      return;
    }
    if (node.type !== "text") return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    const span = text.slice(start, end);
    for (const hit of span.matchAll(reference)) {
      const value = hit[0];
      if (value.includes(".") || value.includes("/")) continue;
      const index = start + hit.index;
      if (index > 0 && /[\w/#@.\\-]/.test(text[index - 1])) continue;
      const issue = value.startsWith("#");
      if (!issue && !/[a-f]/i.test(value)) continue;
      const path = issue ? "issues/" + value.slice(1) : "commit/" + value;
      chunks.push(text.slice(cursor, index), "[", value, "](", base, "/", path, ")");
      cursor = index + value.length;
    }
  }
  visit(fromMarkdown(text));
  return cursor ? chunks.join("") + text.slice(cursor) : text;
}
