import { parser, Strikethrough, Table, TaskList } from "@lezer/markdown";
import { normalizeCjkEmphasis } from "@/components/markdown/cjk-emphasis";
import { findLinks, type TextRange } from "./text-links";

// A harness tag on its own line must not obscure a code fence on the next line.
const markdown = parser.configure([Strikethrough, Table, TaskList, { remove: ["HTMLBlock"] }]);
const MAX_LIVE_MARKDOWN_LENGTH = 32_768;
export type DraftMark = TextRange & {
  kind: "heading" | "emphasis" | "code" | "marker" | "link" | "url";
};

function markKind(name: string): DraftMark["kind"] | undefined {
  if (name.startsWith("ATXHeading") || name.startsWith("SetextHeading")) return "heading";
  switch (name) {
    case "StrongEmphasis":
    case "Emphasis":
    case "Strikethrough":
      return "emphasis";
    case "CodeBlock":
    case "FencedCode":
    case "InlineCode":
      return "code";
    case "Link":
    case "Image":
    case "Autolink":
    case "LinkReference":
      return "link";
    case "ListMark":
    case "QuoteMark":
    case "TaskMarker":
    case "TableDelimiter":
    case "HorizontalRule":
    case "Escape":
      return "marker";
  }
}

/** Offsets are always into the unmodified source, including delimiters. */
export function messageMarkdownMarks(text: string, links = findLinks(text)): DraftMark[] {
  if (!/[#*_`~[<>|\\]|^(?: {4}|\t| {0,3}(?:[-+=]|\d+[.)]))/m.test(text)) return [];
  const marks: DraftMark[] = [];
  const source = normalizeCjkEmphasis(text);
  let linkIndex = 0;
  markdown.parse(source).iterate({
    enter({ name, from, to }) {
      const kind = markKind(name);
      if (!kind) return;
      // A bare URL may itself contain brackets or emphasis delimiters.
      while (linkIndex < links.length && links[linkIndex].end <= from) linkIndex++;
      const link = links[linkIndex];
      if (link && link.start <= from && to <= link.end) return false;
      // CJK normalization only moves ** across adjacent punctuation. Include the
      // punctuation and both original delimiters when painting the editor.
      if (source !== text && name === "StrongEmphasis" && source.startsWith("**", from)) {
        from = text.lastIndexOf("**", from);
        to = text.indexOf("**", to - 2) + 2;
      }
      marks.push({ start: from, end: to, kind });
      // One style for the whole construct. Never interpret the contents of a code fence.
      return false;
    },
  });
  return marks;
}

/** The input still holds the whole draft when a large paste exceeds the live styling budget. */
export function draftMarks(text: string): DraftMark[] {
  const links = findLinks(text);
  const marks = text.length <= MAX_LIVE_MARKDOWN_LENGTH ? messageMarkdownMarks(text, links) : [];
  if (!links.length) return marks;
  const result: DraftMark[] = [];
  let index = 0;
  for (const link of links) {
    while (index < marks.length && marks[index].end <= link.start) result.push(marks[index++]);
    if (index === marks.length || marks[index].start >= link.end) {
      result.push({ ...link, kind: "url" });
    }
  }
  return result.concat(marks.slice(index));
}
