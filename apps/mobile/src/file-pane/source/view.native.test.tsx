// @vitest-environment jsdom
import React, { forwardRef, useImperativeHandle } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SOURCE_PRESENTATION_BUDGETS } from "./presentation";

interface ListProps {
  data: Array<{ number: number; tokens: Array<{ text: string; style: string | null }> }>;
  keyExtractor: (item: ListProps["data"][number]) => string;
  getItemLayout: (data: null, index: number) => { length: number; offset: number; index: number };
  renderItem: (info: { item: ListProps["data"][number]; index: number }) => React.ReactNode;
}

const h = vi.hoisted(() => ({
  list: null as unknown,
  scrollToIndex: null as unknown as (input: unknown) => void,
}));

vi.mock("react-native", async (importOriginal) => {
  const original = await importOriginal<typeof import("react-native")>();
  return {
    ...original,
    // A list that renders every row: jsdom has no layout for a virtualized window.
    FlatList: forwardRef(function FlatList(props: ListProps, ref) {
      h.list = props;
      useImperativeHandle(ref, () => ({
        scrollToIndex: (input: unknown) => h.scrollToIndex(input),
      }));
      return (
        <div data-testid="source-lines">
          {props.data.map((item, index) => (
            <div key={props.keyExtractor(item)} data-testid="source-line">
              {props.renderItem({ item, index })}
            </div>
          ))}
        </div>
      );
    }),
  };
});

const { FileSourceView } = await import("./view.native");

type Props = React.ComponentProps<typeof FileSourceView>;

function element(overrides: Partial<Props> = {}) {
  return (
    <FileSourceView
      content={"const one = 1;\nconst two = 2;"}
      filename="src/main.ts"
      location={{ path: "src/main.ts" }}
      navigationRevision={1}
      size={30}
      theme={{} as Props["theme"]}
      tooLargeMessage="Too large to display"
      {...overrides}
    />
  );
}

function list(): ListProps {
  return h.list as ListProps;
}

/** Each rendered row as its line number and text. */
function rows(): string[] {
  return screen.getAllByTestId("source-line").map((row) => row.textContent ?? "");
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.list = null;
  h.scrollToIndex = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FileSourceView on native", () => {
  it("lists the source one numbered row per line", () => {
    render(element());

    expect(rows()).toEqual(["1const one = 1;", "2const two = 2;"]);
    expect(h.scrollToIndex).not.toHaveBeenCalled();
  });

  it("highlights a file within the highlighting budget", () => {
    render(element());

    const styles = list().data.flatMap((line) => line.tokens.map((token) => token.style));
    expect(styles.some((style) => style !== null)).toBe(true);
    expect(
      list()
        .data[0]!.tokens.map((token) => token.text)
        .join(""),
    ).toBe("const one = 1;");
  });

  it("shows a file over the highlighting budget as plain text, one token per line", () => {
    render(element({ size: SOURCE_PRESENTATION_BUDGETS.native.highlighted + 1 }));

    expect(list().data).toEqual([
      { number: 1, tokens: [{ text: "const one = 1;", style: null }] },
      { number: 2, tokens: [{ text: "const two = 2;", style: null }] },
    ]);
  });

  it("says a file over the plain-text budget is too large instead of listing it", () => {
    render(element({ size: SOURCE_PRESENTATION_BUDGETS.native.plain + 1 }));

    expect(screen.getByTestId("file-source-too-large").textContent).toBe("Too large to display");
    expect(screen.queryByTestId("source-lines")).toBeNull();
  });

  it.each([
    ["Windows", "one\r\ntwo\r\nthree"],
    ["classic Mac", "one\rtwo\rthree"],
  ])("splits %s line endings into rows without stray breaks", (_name, content) => {
    render(element({ content, filename: "notes.txt" }));

    expect(rows()).toEqual(["1one", "2two", "3three"]);
  });

  it("lays every row out at one fixed height so line navigation lands exactly", () => {
    render(element());

    expect(list().getItemLayout(null, 0)).toEqual({ length: 20, offset: 0, index: 0 });
    expect(list().getItemLayout(null, 7)).toEqual({ length: 20, offset: 140, index: 7 });
  });

  it("centres the requested line, clamped to the file, and again on re-navigation", () => {
    const content = "one\ntwo\nthree\nfour";
    const view = render(element({ content, location: { path: "src/main.ts", lineStart: 3 } }));

    expect(h.scrollToIndex).toHaveBeenLastCalledWith({
      index: 2,
      animated: false,
      viewPosition: 0.5,
    });

    view.rerender(
      element({ content, location: { path: "src/main.ts", lineStart: 3 }, navigationRevision: 2 }),
    );
    expect(h.scrollToIndex).toHaveBeenCalledTimes(2);

    view.rerender(
      element({ content, location: { path: "src/main.ts", lineStart: 90 }, navigationRevision: 3 }),
    );
    expect(h.scrollToIndex).toHaveBeenLastCalledWith({
      index: 3,
      animated: false,
      viewPosition: 0.5,
    });
  });
});
