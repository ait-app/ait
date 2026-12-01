// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ParsedDiffFile } from "@ait/protocol/messages";
import { DocumentFileHeader } from "./document-file-header";
import type { DiffDocumentProps, DiffFileSection } from "./types";

interface CapturedHeaderProps {
  isSelected: boolean;
  interactive: boolean;
  onActivate: (path: string) => void;
  onOpenFile?: (path: string) => void;
}

const header = vi.hoisted(() => ({ renders: [] as CapturedHeaderProps[] }));

vi.mock("@/git/file-header", () => ({
  FileHeader: (props: CapturedHeaderProps) => {
    header.renders.push(props);
    return null;
  },
}));

const parsed: ParsedDiffFile = {
  path: "src/a.ts",
  isNew: false,
  isDeleted: false,
  additions: 1,
  deletions: 0,
  hunks: [],
};

const section: DiffFileSection = {
  file: parsed,
  fileIndex: 0,
  path: "src/a.ts",
  top: 0,
  headerHeight: 30,
  bodyTop: 30,
  bodyHeight: 0,
  bottom: 30,
  gutterWidth: 20,
  contentWidth: 100,
  rowStart: 0,
  rowEnd: 0,
  isCollapsed: false,
};

const onToggleFile = vi.fn();
const onSelectPath = vi.fn();

function element(mode: DiffDocumentProps["mode"], selectedPath: string | null = null) {
  return (
    <DocumentFileHeader
      file={section}
      selectedPath={selectedPath}
      mode={mode}
      onToggleFile={onToggleFile}
      onSelectPath={onSelectPath}
    />
  );
}

afterEach(() => {
  cleanup();
  header.renders.length = 0;
  vi.clearAllMocks();
});

describe("DocumentFileHeader", () => {
  it("collapses a working-tree file but not a commit file", () => {
    const { rerender } = render(element({ kind: "working" }));
    header.renders.at(-1)!.onActivate("src/a.ts");
    expect(onToggleFile).toHaveBeenCalledWith("src/a.ts");
    expect(header.renders.at(-1)!.interactive).toBe(true);

    rerender(element({ kind: "commit" }));
    header.renders.at(-1)!.onActivate("src/a.ts");
    expect(onToggleFile).toHaveBeenCalledOnce();
    expect(header.renders.at(-1)!.interactive).toBe(false);
  });

  it("skips re-rendering when only an equivalent mode object changes", () => {
    const onOpenFile = vi.fn();
    const { rerender } = render(element({ kind: "working", onOpenFile }));
    rerender(element({ kind: "working", onOpenFile }));
    expect(header.renders).toHaveLength(1);

    rerender(element({ kind: "working", onOpenFile: vi.fn() }));
    expect(header.renders).toHaveLength(2);

    rerender(element({ kind: "commit" }));
    rerender(element({ kind: "commit" }));
    expect(header.renders).toHaveLength(3);
  });

  it("re-renders when the file becomes selected", () => {
    const mode = { kind: "commit" } as const;
    const { rerender } = render(element(mode));
    rerender(element(mode, "src/a.ts"));

    expect(header.renders.map((props) => props.isSelected)).toEqual([false, true]);
  });
});
