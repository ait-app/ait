import { fromMarkdown } from "mdast-util-from-markdown";
import { isAbsolutePath } from "@/utils/path";
import { referenceDefinitions } from "../reference-definitions";

const START = "\uE200visualize\uE202";
const END = "\uE201";

export interface Visualization {
  path: string;
  title?: string;
  wide: boolean;
}

type Segment =
  | { kind: "markdown"; start: number; source: string }
  | { kind: "visualization"; start: number; reference: Visualization };

function parseReference(line: string): Visualization | null {
  if (!line.startsWith(START) || !line.endsWith(END)) return null;
  try {
    const { path, title, mode } = JSON.parse(line.slice(START.length, -1));
    if (
      typeof path !== "string" ||
      !isAbsolutePath(path) ||
      path.includes("\0") ||
      /^[\\/]{2}|[\r\n]|[\\/]\.{1,2}[\\/]/.test(path) ||
      !/\.html$/i.test(path)
    )
      return null;
    return {
      path,
      title: typeof title === "string" ? title.trim() || undefined : undefined,
      wide: mode === "wide",
    };
  } catch {
    return null;
  }
}

// A new line or control marker may change Markdown context. The rest of the
// streaming JSON and subsequent prose should not trigger a full parse per frame.
export function visualizationPrefix(text: string, streaming: boolean): string {
  if (!text.includes("\uE200")) return "";
  if (!streaming) return text;
  // A closing backtick on the growing line can turn earlier lines into literal code.
  const boundary = Math.max(
    text.lastIndexOf("\n"),
    text.lastIndexOf("\uE200"),
    text.lastIndexOf("`"),
  );
  return text.slice(0, boundary + 1);
}

export function visualizationContext(prefix: string) {
  if (!prefix) return null;
  const tree = fromMarkdown(prefix);
  const offsets: number[] = [];
  // Only a standalone line starting in plain paragraph text can load a file.
  // In particular, examples in fences and multi-line code spans stay literal.
  for (const node of tree.children) {
    if (node.type !== "paragraph") continue;
    for (const child of node.children) {
      if (child.type !== "text" || !child.position) continue;
      const start = child.position.start.offset!;
      const text = prefix.slice(start, child.position.end.offset);
      for (const match of text.matchAll(/\uE200/g)) {
        const offset = start + match.index;
        const lineStart = prefix.lastIndexOf("\n", offset - 1) + 1;
        if (/^ {0,3}$/.test(prefix.slice(lineStart, offset))) offsets.push(offset);
      }
    }
  }
  return offsets.length ? { offsets, definitions: referenceDefinitions(tree) } : null;
}

/** Read the original JSON before Markdown normalization can change paths or titles. */
export function splitVisualizations(
  source: string,
  streaming: boolean,
  context = visualizationContext(visualizationPrefix(source, streaming)),
): Segment[] | null {
  if (!context) return null;
  const { offsets, definitions } = context;
  const segments: Segment[] = [];
  let cursor = 0;
  function markdown(end: number) {
    const text = source.slice(cursor, end);
    if (text.trim())
      segments.push({
        kind: "markdown",
        start: cursor,
        source: definitions ? definitions + "\n\n" + text : text,
      });
  }

  for (const offset of offsets) {
    const newline = source.indexOf("\n", offset);
    const end = newline < 0 ? source.length : newline;
    const line = source.slice(offset, end).trimEnd();
    const reference = parseReference(line);
    // Don't flash the private-use glyphs or a partial Host path during reveal.
    const pending =
      streaming &&
      newline < 0 &&
      (START.startsWith(line) || (line.startsWith(START) && !line.includes(END)));
    if (!reference && !pending) continue;
    markdown(source.lastIndexOf("\n", offset - 1) + 1);
    // The live block may still become a code example. It also moves to a new
    // list row when settled. Only start the Host read and mount the viewer there.
    if (reference && !streaming) segments.push({ kind: "visualization", start: offset, reference });
    cursor = end;
  }
  if (!cursor) return null;
  markdown(source.length);
  return segments;
}
