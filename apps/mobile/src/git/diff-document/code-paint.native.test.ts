import type { ParsedDiffFile } from "@ait/protocol/messages";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildDiffDocumentModel } from "./model";
import {
  createNativePaints,
  recordNativeHeaderPicture,
  recordNativeSlabPictures,
} from "./paint.native";
import {
  createNativeHeaderTextLayout,
  createNativeTextLayoutStore,
  createNativeTextMeasurer,
  disposeNativeTextLayout,
  prepareNativeTextLayout,
  shapeNativeHeaderText,
} from "./text.native";
import type { DiffPalette } from "./types";

type DrawOp =
  | { op: "rect"; x: number; y: number; width: number; height: number; color: string }
  | { op: "text"; text: string; x: number; y: number; color: string }
  | { op: "paragraph"; text: string; x: number; y: number; colors: string[] }
  | { op: "rrect"; color: string; style: string | null }
  | { op: "line"; color: string }
  | { op: "circle"; color: string }
  | { op: "clip"; x: number; width: number };

interface FakePicture {
  bounds: { width: number; height: number };
  ops: DrawOp[];
}

interface FakeParagraph {
  text: string;
  fontSize: number;
  families: string[] | undefined;
  layoutWidth: number;
  dispose: ReturnType<typeof vi.fn>;
}

/** Shaped text is 9px a character, primary-font text 8px, so each path is recognisable. */
const graphics = vi.hoisted(() => {
  const paragraphs: FakeParagraph[] = [];
  const fonts: { family: string; size: number; dispose: ReturnType<typeof vi.fn> }[] = [];
  return { paragraphs, fonts, installed: ["Menlo", "Fira Code"] };
});

vi.mock("@shopify/react-native-skia", () => {
  interface FakePaint {
    color: string;
    style: string | null;
    setColor(color: string): void;
    setStyle(style: string): void;
    setStrokeWidth(): void;
    setStrokeCap(): void;
    setStrokeJoin(): void;
    copy(): FakePaint;
    dispose(): void;
  }
  const createPaint = (color = "", style: string | null = null): FakePaint => ({
    color,
    style,
    setColor(next) {
      this.color = next;
    },
    setStyle(next) {
      this.style = next;
    },
    setStrokeWidth() {},
    setStrokeCap() {},
    setStrokeJoin() {},
    copy() {
      return createPaint(this.color, this.style);
    },
    dispose() {},
  });
  return {
    ClipOp: { Intersect: "intersect" },
    PaintStyle: { Stroke: "stroke" },
    StrokeCap: { Round: "round" },
    StrokeJoin: { Round: "round" },
    listFontFamilies: () => graphics.installed,
    matchFont: ({ fontFamily, fontSize }: { fontFamily: string; fontSize: number }) => {
      const font = {
        family: fontFamily,
        size: fontSize,
        getGlyphIDs: (text: string) =>
          Array.from(text, (character) => (character.charCodeAt(0) < 128 ? 1 : 0)),
        getTextWidth: (text: string) => text.length * 8,
        dispose: vi.fn(),
      };
      graphics.fonts.push(font);
      return font;
    },
    Skia: {
      Color: (color: string) => color,
      Paint: () => createPaint(),
      XYWHRect: (x: number, y: number, width: number, height: number) => ({ x, y, width, height }),
      RRectXY: (rect: unknown, rx: number, ry: number) => ({ rect, rx, ry }),
      PictureRecorder: () => {
        const picture: FakePicture = { bounds: { width: 0, height: 0 }, ops: [] };
        const canvas = {
          drawRect(
            rect: { x: number; y: number; width: number; height: number },
            paint: FakePaint,
          ) {
            picture.ops.push({ op: "rect", ...rect, color: paint.color });
          },
          drawText(text: string, x: number, y: number, paint: FakePaint) {
            picture.ops.push({ op: "text", text, x, y, color: paint.color });
          },
          drawRRect(_rect: unknown, paint: FakePaint) {
            picture.ops.push({ op: "rrect", color: paint.color, style: paint.style });
          },
          drawLine(_x1: number, _y1: number, _x2: number, _y2: number, paint: FakePaint) {
            picture.ops.push({ op: "line", color: paint.color });
          },
          drawCircle(_x: number, _y: number, _radius: number, paint: FakePaint) {
            picture.ops.push({ op: "circle", color: paint.color });
          },
          clipRect(rect: { x: number; width: number }) {
            picture.ops.push({ op: "clip", x: rect.x, width: rect.width });
          },
          save() {},
          restore() {},
          ops: picture.ops,
        };
        return {
          beginRecording(bounds: { width: number; height: number }) {
            picture.bounds = { width: bounds.width, height: bounds.height };
            return canvas;
          },
          finishRecordingAsPicture: () => picture,
        };
      },
      ParagraphBuilder: {
        Make: () => {
          const runs: { text: string; color: string; fontSize: number; families?: string[] }[] = [];
          let current: { color: string; fontSize: number; fontFamilies?: string[] } | null = null;
          const builder = {
            pushStyle(style: { color: string; fontSize: number; fontFamilies?: string[] }) {
              current = style;
              return builder;
            },
            addText(text: string) {
              runs.push({
                text,
                color: current?.color ?? "",
                fontSize: current?.fontSize ?? 0,
                families: current?.fontFamilies,
              });
              return builder;
            },
            pop: () => builder,
            build() {
              const text = runs.map((run) => run.text).join("");
              const paragraph = {
                text,
                fontSize: runs[0]?.fontSize ?? 0,
                families: runs[0]?.families,
                layoutWidth: 0,
                layout(width: number) {
                  paragraph.layoutWidth = width;
                },
                getLongestLine: () => Math.min(text.length * 9, paragraph.layoutWidth),
                getHeight: () => 16,
                getRectsForRange: (_start: number, end: number) => [
                  { x: 0, width: end * 9 },
                  { x: 0, width: 1 },
                ],
                paint(canvas: { ops: DrawOp[] }, x: number, y: number) {
                  canvas.ops.push({
                    op: "paragraph",
                    text,
                    x,
                    y,
                    colors: runs.map((run) => run.color),
                  });
                },
                dispose: vi.fn(),
              };
              graphics.paragraphs.push(paragraph);
              return paragraph;
            },
          };
          return builder;
        },
      },
    },
  };
});

const palette: DiffPalette = {
  surface: "surface",
  headerSurface: "header-surface",
  border: "border",
  foreground: "foreground",
  foregroundMuted: "muted",
  addition: "addition",
  deletion: "deletion",
  additionBackground: "addition-bg",
  deletionBackground: "deletion-bg",
  emptyBackground: "empty-bg",
  selection: "selection",
  headerActiveSurface: "header-active",
  headerBorder: "header-border",
  statusSuccess: "success",
  statusDanger: "danger",
  statusWarning: "warning",
  syntax: { keyword: "purple", string: "muted" },
};

function sourceFile(overrides: Partial<ParsedDiffFile> = {}): ParsedDiffFile {
  return {
    path: "src/git/pane.tsx",
    isNew: false,
    isDeleted: false,
    additions: 3,
    deletions: 1,
    hunks: [
      {
        oldStart: 7,
        oldCount: 2,
        newStart: 7,
        newCount: 2,
        lines: [
          { type: "header", content: "@@ -7,2 +7,2 @@" },
          { type: "context", content: "keep me" },
          { type: "remove", content: "old b" },
          {
            type: "add",
            content: "let b",
            tokens: [
              { text: "let", style: "keyword" },
              { text: " b", style: null },
            ],
          },
        ],
      },
    ],
    ...overrides,
  };
}

function buildModel(
  files: ParsedDiffFile[],
  options: { layout?: "unified" | "split"; collapsed?: string[] } = {},
) {
  return buildDiffDocumentModel({
    files,
    collapsedFilePaths: new Set(options.collapsed ?? []),
    layout: options.layout ?? "unified",
    wrapLines: false,
    viewportWidth: 400,
    typography: { family: "Menlo", size: 12, lineHeight: 18 },
    measureText: { measure: (text) => text.length * 8 },
    palette,
    labels: { binary: "Binary file", tooLarge: "Too large" },
  });
}

function textStore() {
  return createNativeTextLayoutStore({
    configuredFamily: "Menlo",
    fontSize: 12,
    lineHeight: 18,
    palette,
  });
}

function recordSlab(model: ReturnType<typeof buildModel>, fileIndex = 0) {
  const store = textStore();
  const pictures = recordNativeSlabPictures({
    model,
    fileIndex,
    top: model.files[fileIndex]?.bodyTop ?? 0,
    height: 200,
    viewportWidth: 400,
    textLayout: prepareNativeTextLayout(store, model),
    paints: createNativePaints(palette),
  }) as unknown as {
    fixed: FakePicture;
    gutter: FakePicture;
    content: { unified: FakePicture; left: FakePicture; right: FakePicture };
  };
  return pictures;
}

function texts(picture: FakePicture) {
  return picture.ops.filter((op) => op.op === "text");
}

function rects(picture: FakePicture, color: string) {
  return picture.ops.filter((op) => op.op === "rect" && op.color === color);
}

function headerLayout(family = "system-ui") {
  return createNativeHeaderTextLayout({
    configuredFamily: family,
    fontSize: 14,
    statFontSize: 12,
    palette,
  });
}

function recordHeader(file: ParsedDiffFile, viewportWidth = 400) {
  const model = buildModel([file]);
  return recordNativeHeaderPicture({
    file: model.files[0]!,
    viewportWidth,
    textLayout: headerLayout(),
    paints: createNativePaints(palette),
  }) as unknown as FakePicture;
}

beforeEach(() => {
  graphics.paragraphs.length = 0;
  graphics.fonts.length = 0;
  graphics.installed = ["Menlo", "Fira Code"];
});

describe("createNativePaints", () => {
  it("keeps one text paint per distinct colour the diff can draw", () => {
    const paints = createNativePaints(palette);

    // The string colour repeats the muted foreground, so they share a paint.
    expect(Object.keys(paints.text).sort()).toEqual(["foreground", "muted", "purple"]);
    expect((paints.additionBackground as unknown as { color: string }).color).toBe("addition-bg");
  });
});

describe("native header text layout", () => {
  it("drops quoting and the platform's system-font sentinels from the family list", () => {
    expect(headerLayout("'Inter', \"SF Pro\", system-ui, normal, Inter").families).toEqual([
      "Inter",
      "SF Pro",
    ]);
    expect(headerLayout("system-ui").families).toBeUndefined();
  });

  it("shapes a stat at the stat size in its tone, and body text within a maximum width", () => {
    const stat = shapeNativeHeaderText({
      layout: headerLayout("Inter"),
      text: "+12",
      size: "stat",
      tone: "statusSuccess",
    });
    expect(stat.width).toBe(27);
    expect(stat.height).toBe(16);
    expect(graphics.paragraphs[0]).toMatchObject({ fontSize: 12, families: ["Inter"] });

    const name = shapeNativeHeaderText({
      layout: headerLayout(),
      text: "a-very-long-file-name.tsx",
      size: "body",
      tone: "foreground",
      maximumWidth: 60,
    });
    expect(name.width).toBe(60);
    expect(graphics.paragraphs[1]).toMatchObject({ fontSize: 14, families: undefined });
  });
});

describe("recordNativeHeaderPicture", () => {
  it("draws the bottom rule, the stats beside the change icon, then name and directory", () => {
    const picture = recordHeader(sourceFile());

    expect(picture.bounds).toEqual({ width: 400, height: 30 });
    expect(rects(picture, "header-border")).toEqual([
      { op: "rect", x: 0, y: 29, width: 400, height: 1, color: "header-border" },
    ]);
    const paragraphs = picture.ops.filter((op) => op.op === "paragraph");
    // Icon at 378; "+3" and "-1" are 18px each with 4px between and 8px before the icon.
    expect(paragraphs).toEqual([
      { op: "paragraph", text: "+3", x: 330, y: 6, colors: ["success"] },
      { op: "paragraph", text: "-1", x: 352, y: 6, colors: ["danger"] },
      { op: "paragraph", text: "pane.tsx", x: 12, y: 6, colors: ["foreground"] },
      { op: "paragraph", text: "src/git", x: 88, y: 6, colors: ["muted"] },
    ]);
    expect(picture.ops.find((op) => op.op === "clip")).toEqual({ op: "clip", x: 12, width: 318 });
    for (const paragraph of graphics.paragraphs) expect(paragraph.dispose).toHaveBeenCalledOnce();
  });

  it.each([
    [{}, "warning", ["rrect", "circle"]],
    [{ isNew: true }, "success", ["rrect", "line", "line"]],
    [{ isDeleted: true }, "danger", ["rrect", "line"]],
  ] as const)("draws the change icon for %o in %s", (overrides, color, shapes) => {
    const picture = recordHeader(sourceFile(overrides));

    const icon = picture.ops.filter((op) => ["rrect", "line", "circle"].includes(op.op));
    expect(icon.map((op) => op.op)).toEqual(shapes);
    expect(icon.every((op) => "color" in op && op.color === color)).toBe(true);
    expect(icon[0]).toMatchObject({ style: "stroke" });
  });

  it("gives the name priority and elides the directory when the header is narrow", () => {
    const picture = recordHeader(sourceFile({ path: "packages/app/src/git/pane.tsx" }), 170);

    // 88px remain before the stats: the 72px name fits, the directory gets the 12px left.
    const paragraphs = picture.ops.filter((op) => op.op === "paragraph").slice(2);
    expect(paragraphs.map((op) => "text" in op && op.text)).toEqual([
      "pane.tsx",
      "packages/app/src/git",
    ]);
    const directory = graphics.paragraphs.findLast(
      (paragraph) => paragraph.text === "packages/app/src/git",
    );
    expect(directory?.layoutWidth).toBe(12);
  });

  it("truncates the name itself and drops the directory when even the name does not fit", () => {
    const picture = recordHeader(sourceFile({ path: "src/a-very-long-component-name.tsx" }), 150);

    const paragraphs = picture.ops.filter((op) => op.op === "paragraph").slice(2);
    expect(paragraphs.map((op) => "text" in op && op.text)).toEqual([
      "a-very-long-component-name.tsx",
    ]);
    expect(
      graphics.paragraphs.findLast((paragraph) => paragraph.text.startsWith("a-very"))?.layoutWidth,
    ).toBe(68);
  });

  it("draws only the name for a file at the repository root", () => {
    const picture = recordHeader(sourceFile({ path: "README.md" }));

    const paragraphs = picture.ops.filter((op) => op.op === "paragraph").slice(2);
    expect(paragraphs.map((op) => "text" in op && op.text)).toEqual(["README.md"]);
  });
});

describe("recordNativeSlabPictures", () => {
  it("paints each row's background by its change type and the body's closing rule", () => {
    const model = buildModel([sourceFile()]);
    const { fixed } = recordSlab(model);

    expect(fixed.bounds).toEqual({ width: 400, height: 200 });
    expect(fixed.ops[0]).toEqual({
      op: "rect",
      x: 0,
      y: 0,
      width: 400,
      height: 200,
      color: "surface",
    });
    expect(rects(fixed, "header-surface")).toEqual([
      { op: "rect", x: 0, y: 0, width: 400, height: 18, color: "header-surface" },
    ]);
    expect(rects(fixed, "deletion-bg")).toEqual([
      { op: "rect", x: 0, y: 36, width: 400, height: 18, color: "deletion-bg" },
    ]);
    expect(rects(fixed, "addition-bg")).toEqual([
      { op: "rect", x: 0, y: 54, width: 400, height: 18, color: "addition-bg" },
    ]);
    const file = model.files[0]!;
    expect(rects(fixed, "border")).toContainEqual({
      op: "rect",
      x: 0,
      y: file.bottom - 1 - file.bodyTop,
      width: 400,
      height: 1,
      color: "border",
    });
  });

  it("right-aligns line numbers in the gutter, toned by the change", () => {
    const model = buildModel([sourceFile()]);
    const { fixed, gutter } = recordSlab(model);
    const gutterWidth = model.files[0]!.gutterWidth;

    const numbers = (picture: FakePicture) =>
      texts(picture).map((op) => [op.text, op.x, Math.round(op.y * 100) / 100, op.color]);
    // The hunk header row has no line number; the baseline sits 78% down each 18px row.
    const expected = [
      ["", gutterWidth - 7, 14.04, "muted"],
      ["7", gutterWidth - 15, 32.04, "muted"],
      ["8", gutterWidth - 15, 50.04, "deletion"],
      ["8", gutterWidth - 15, 68.04, "addition"],
    ];
    expect(numbers(fixed)).toEqual(expected);
    // The gutter layer repeats the numbers so they stay put over horizontally scrolled code.
    expect(numbers(gutter)).toEqual(expected);
    expect(rects(gutter, "border")).toHaveLength(4);
    expect(rects(gutter, "border")[0]).toMatchObject({ x: gutterWidth, width: 1, height: 18 });
  });

  it("draws unified code after the gutter, colouring highlighted runs", () => {
    const model = buildModel([sourceFile()]);
    const { content } = recordSlab(model);
    const textX = model.files[0]!.gutterWidth + 8;

    expect(texts(content.unified)).toEqual([
      { op: "text", text: "@@ -7,2 +7,2 @@", x: textX, y: expect.any(Number), color: "muted" },
      { op: "text", text: "keep me", x: textX, y: expect.any(Number), color: "foreground" },
      { op: "text", text: "old b", x: textX, y: expect.any(Number), color: "foreground" },
      { op: "text", text: "let", x: textX, y: expect.any(Number), color: "purple" },
      { op: "text", text: " b", x: textX + 24, y: expect.any(Number), color: "foreground" },
    ]);
    expect(texts(content.left)).toEqual([]);
    expect(texts(content.right)).toEqual([]);
  });

  it("splits old and new code into separate layers so each side scrolls on its own", () => {
    const model = buildModel([sourceFile()], { layout: "split" });
    const { fixed, content } = recordSlab(model);
    const gutterWidth = model.files[0]!.gutterWidth;

    expect(texts(content.unified).map((op) => op.text)).toEqual(["@@ -7,2 +7,2 @@"]);
    expect(texts(content.left).map((op) => [op.text, op.x])).toEqual([
      ["keep me", gutterWidth + 8],
      ["old b", gutterWidth + 8],
    ]);
    expect(texts(content.right).map((op) => [op.text, op.x])).toEqual([
      ["keep me", 200 + gutterWidth + 8],
      ["let", 200 + gutterWidth + 8],
      [" b", 200 + gutterWidth + 8 + 24],
    ]);
    // Each half gets its own background and gutter divider.
    expect(rects(fixed, "deletion-bg")).toEqual([
      { op: "rect", x: 0, y: 36, width: 200, height: 18, color: "deletion-bg" },
    ]);
    expect(rects(fixed, "addition-bg")).toEqual([
      { op: "rect", x: 200, y: 36, width: 200, height: 18, color: "addition-bg" },
    ]);
  });

  it("fills the missing side of an unpaired split row with the empty background", () => {
    const added = sourceFile({
      hunks: [
        {
          oldStart: 0,
          oldCount: 0,
          newStart: 1,
          newCount: 1,
          lines: [{ type: "add", content: "brand new" }],
        },
      ],
    });
    const { fixed, gutter } = recordSlab(buildModel([added], { layout: "split" }));

    // Row 0 is the hunk header; the added line sits alone on the right of row 1.
    expect(rects(fixed, "empty-bg")).toContainEqual({
      op: "rect",
      x: 0,
      y: 18,
      width: 200,
      height: 18,
      color: "empty-bg",
    });
    expect(
      texts(gutter)
        .filter((op) => op.text !== "")
        .map((op) => [op.text, op.color]),
    ).toEqual([["1", "addition"]]);
  });

  it("paints text the primary font cannot draw through a shaped paragraph", () => {
    const shaped = sourceFile({
      hunks: [
        {
          oldStart: 1,
          oldCount: 0,
          newStart: 1,
          newCount: 1,
          lines: [
            {
              type: "add",
              content: "let 名前",
              tokens: [
                { text: "let", style: "keyword" },
                { text: " 名前", style: null },
              ],
            },
          ],
        },
      ],
    });
    const model = buildModel([shaped]);
    const { content } = recordSlab(model);

    expect(texts(content.unified)).toEqual([]);
    expect(content.unified.ops.filter((op) => op.op === "paragraph")).toEqual([
      {
        op: "paragraph",
        text: "let 名前",
        x: model.files[0]!.gutterWidth + 8,
        y: 0,
        colors: ["purple", "foreground"],
      },
    ]);
  });

  it("draws only the requested file's closing rule and nothing for a collapsed file", () => {
    const model = buildModel([sourceFile({ path: "a.ts" }), sourceFile({ path: "b.ts" })], {
      collapsed: ["b.ts"],
    });

    const first = recordSlab(model, 0);
    expect(
      rects(first.fixed, "border").filter((op) => op.op === "rect" && op.width === 400),
    ).toHaveLength(1);

    const second = recordSlab(model, 1);
    expect(texts(second.content.unified)).toEqual([]);
    expect(rects(second.fixed, "border")).toEqual([]);
  });
});

describe("native text layout store", () => {
  it("uses the first configured family that is installed, else the system font", () => {
    createNativeTextLayoutStore({
      configuredFamily: "'JetBrains Mono', Fira Code",
      fontSize: 13,
      lineHeight: 20,
      palette,
    });
    expect(graphics.fonts.at(-1)).toMatchObject({ family: "Fira Code", size: 13 });

    graphics.installed = [];
    createNativeTextLayoutStore({ configuredFamily: "", fontSize: 13, lineHeight: 20, palette });
    expect(graphics.fonts.at(-1)).toMatchObject({ family: "System" });
  });

  it("shapes only the lines that need it and reuses them across preparations", () => {
    const file = sourceFile({
      hunks: [
        {
          oldStart: 1,
          oldCount: 2,
          newStart: 1,
          newCount: 2,
          lines: [
            { type: "context", content: "plain ascii" },
            { type: "context", content: "héllo" },
            { type: "header", content: "@@ naïve @@" },
          ],
        },
      ],
    });
    const model = buildModel([file]);
    const store = textStore();

    const layout = prepareNativeTextLayout(store, model);
    expect(graphics.paragraphs.map((paragraph) => paragraph.text)).toEqual([
      "héllo",
      "@@ naïve @@",
    ]);
    expect(layout.paragraphs[0]).toEqual([[null]]);
    expect(layout.paragraphs[1]?.[0]?.[0]).toBe(graphics.paragraphs[0]);
    expect(graphics.paragraphs[0]?.layoutWidth).toBe(100_000);

    prepareNativeTextLayout(store, model);
    expect(graphics.paragraphs).toHaveLength(2);
  });

  it("shapes only the window being prepared and releases what scrolls out of it", () => {
    const file = sourceFile({
      hunks: [
        {
          oldStart: 1,
          oldCount: 2,
          newStart: 1,
          newCount: 2,
          lines: [
            { type: "context", content: "première" },
            { type: "context", content: "deuxième" },
          ],
        },
      ],
    });
    const model = buildModel([file]);
    const [first, second] = model.rows;
    const store = textStore();

    prepareNativeTextLayout(store, model, { top: first!.top, height: first!.height });
    expect(graphics.paragraphs.map((paragraph) => paragraph.text)).toEqual(["première"]);

    prepareNativeTextLayout(store, model, { top: second!.top, height: second!.height });
    expect(graphics.paragraphs.map((paragraph) => paragraph.text)).toEqual([
      "première",
      "deuxième",
    ]);
    expect(graphics.paragraphs[0]?.dispose).toHaveBeenCalledOnce();
    expect(graphics.paragraphs[1]?.dispose).not.toHaveBeenCalled();

    disposeNativeTextLayout(store);
    expect(graphics.paragraphs[1]?.dispose).toHaveBeenCalledOnce();
    expect(graphics.fonts.at(-1)?.dispose).toHaveBeenCalledOnce();
    expect(store.paragraphsByCell.size).toBe(0);
  });
});

describe("createNativeTextMeasurer", () => {
  it("adds up primary-font widths for plain ASCII without shaping anything", () => {
    const measurer = createNativeTextMeasurer({ configuredFamily: "Menlo", fontSize: 12 });

    expect(measurer.measure("const")).toBe(40);
    expect(measurer.measureWidth?.(["a", "b", "c"])).toBe(24);
    expect(measurer.measureAdvances?.(["a", "b", "c"])).toEqual([8, 16, 24]);
    expect(graphics.paragraphs).toEqual([]);
  });

  it("shapes text the primary font cannot cover, and releases each paragraph", () => {
    const measurer = createNativeTextMeasurer({ configuredFamily: "Menlo", fontSize: 12 });

    expect(measurer.measure("名前")).toBe(18);
    expect(measurer.measureWidth?.(["名", "前", "x"])).toBe(27);
    expect(measurer.measureAdvances?.(["名", "前"])).toEqual([9, 18]);
    expect(graphics.paragraphs).toHaveLength(3);
    for (const paragraph of graphics.paragraphs) {
      expect(paragraph.dispose).toHaveBeenCalledOnce();
      expect(paragraph.fontSize).toBe(12);
    }
  });

  it("shapes ligature candidates even though every glyph exists", () => {
    const measurer = createNativeTextMeasurer({ configuredFamily: "Menlo", fontSize: 12 });

    expect(measurer.measure("a => b")).toBe(54);
  });
});
