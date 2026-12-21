import { describe, expect, it } from "vitest";
import { splitVisualizations } from "./segments";

const path = "/home/user/.codex/visualizations/thread/ait-handoff.html";
const marker = `\uE200visualize\uE202{"path":"${path}"}\uE201`;

describe("Codex visualization references", () => {
  it("keeps the order and the original JSON of standalone references between paragraphs", () => {
    const other = { path: "C:\\work\\a & b.html", title: "A &amp; **B**", mode: "wide" };
    const second = `\uE200visualize\uE202${JSON.stringify(other)}\uE201`;
    const source = `切换场景\r\n  ${marker}  \r\n${second}\r\n**结论**`;
    expect(splitVisualizations(source, false)).toMatchObject([
      { kind: "markdown", source: "切换场景\r\n" },
      { kind: "visualization", reference: { path, wide: false } },
      { kind: "visualization", reference: { path: other.path, title: other.title, wide: true } },
      { kind: "markdown", source: "\n**结论**" },
    ]);
  });

  it("keeps Markdown references working across a visualization", () => {
    const source = `[说明][file]\n\n${marker}\n\n[file]: guide.md`;
    expect(splitVisualizations(source, false)?.[0]).toMatchObject({
      kind: "markdown",
      source: "[file]: <guide.md>\n\n[说明][file]\n\n",
    });
  });

  it("hides the marker until the streaming block settles", () => {
    for (let end = 1; end < marker.length; end++) {
      const text = "之前\n\n" + marker.slice(0, end);
      expect(splitVisualizations(text, true)).toMatchObject([
        { kind: "markdown", source: "之前\n\n" },
      ]);
      expect(splitVisualizations(text, false)).toBeNull();
    }
    expect(splitVisualizations(marker, true)).toEqual([]);
    expect(splitVisualizations(marker, false)).toMatchObject([
      { kind: "visualization", reference: { path } },
    ]);
  });

  it.each([`${marker} inline`, `\`code\n${marker}\ncode\``, `${marker}\n===`])(
    "never mounts a preview while revealing a literal example: %s",
    (source) => {
      for (let end = 1; end <= source.length; end++) {
        const parts = splitVisualizations(source.slice(0, end), true);
        expect(parts?.some((part) => part.kind === "visualization")).not.toBe(true);
      }
      expect(splitVisualizations(source, false)).toBeNull();
    },
  );

  it.each([
    `example: ${marker}`,
    `${marker} inline`,
    `\`${marker}\``,
    `\`code\n${marker}\ncode\``,
    `~~~text\n${marker}\n~~~`,
    `    ${marker}`,
    `> ${marker}`,
    `<pre>\n${marker}\n</pre>`,
    marker.replace("visualize", "other"),
    marker.replace(path, "relative.html"),
    marker.replace(path, "/dir/../secret.html"),
    marker.replace(path, "https://example.org/index.html"),
    marker.replace(path, "//host/share/file.html"),
    marker.replace(path, "/repo/file.md"),
    "\uE200visualize\uE202null\uE201",
    "\uE200visualize\uE202{bad json}\uE201",
  ])("leaves non-references and literal examples alone: %s", (source) => {
    expect(splitVisualizations(source, false)).toBeNull();
    expect(splitVisualizations(source, true)).toBeNull();
  });
});
