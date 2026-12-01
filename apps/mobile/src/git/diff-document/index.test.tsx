// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiffDocument, type DiffDocumentProps } from "./index";

interface CapturedSurfaceProps {
  palette: unknown;
  headerTypography: { family: string; size: number; statSize: number };
  collapsedFilePaths: ReadonlySet<string>;
  onToggleFile: (path: string) => void;
  selectedPath: string | null;
  onSelectPath: (path: string | null) => void;
}

const surface = vi.hoisted(() => ({ props: [] as CapturedSurfaceProps[] }));

vi.mock("./surface", () => ({
  DiffSurface: (props: CapturedSurfaceProps) => {
    surface.props.push(props);
    return null;
  },
}));

const displayPreferences = {
  layout: "unified" as const,
  wrapLines: false,
  codeFontSize: 12,
  monoFontFamily: "monospace",
};

function latest(): CapturedSurfaceProps {
  const props = surface.props.at(-1);
  if (!props) throw new Error("DiffSurface was not rendered");
  return props;
}

afterEach(() => {
  cleanup();
  surface.props.length = 0;
});

describe("DiffDocument", () => {
  it("collapses and expands working-tree files through the owner's state", () => {
    const onChange = vi.fn();
    const props: DiffDocumentProps = {
      files: [],
      displayPreferences,
      mode: { kind: "working" },
      collapseState: { paths: ["src/a.ts"], onChange },
    };
    render(<DiffDocument {...props} />);

    expect([...latest().collapsedFilePaths]).toEqual(["src/a.ts"]);
    expect(latest().headerTypography).toEqual({
      family: expect.any(String),
      size: expect.any(Number),
      statSize: expect.any(Number),
    });

    latest().onToggleFile("src/b.ts");
    expect(onChange).toHaveBeenLastCalledWith(["src/a.ts", "src/b.ts"]);
    latest().onToggleFile("src/a.ts");
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it("ignores collapse toggles for a commit diff", () => {
    render(
      <DiffDocument files={[]} displayPreferences={displayPreferences} mode={{ kind: "commit" }} />,
    );

    expect(latest().collapsedFilePaths.size).toBe(0);
    expect(() => latest().onToggleFile("src/a.ts")).not.toThrow();
  });

  it("tracks the selected file and keeps an equal palette across renders", () => {
    const { rerender } = render(
      <DiffDocument files={[]} displayPreferences={displayPreferences} mode={{ kind: "commit" }} />,
    );
    const firstPalette = latest().palette;

    act(() => {
      latest().onSelectPath("src/c.ts");
    });
    expect(latest().selectedPath).toBe("src/c.ts");

    rerender(
      <DiffDocument
        files={[]}
        displayPreferences={{ ...displayPreferences, wrapLines: true }}
        mode={{ kind: "commit" }}
      />,
    );
    expect(latest().palette).toBe(firstPalette);
  });
});
