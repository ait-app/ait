/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverviewSummary, OverviewToolCallGroup } from "./model";
import { OverviewToolCallGroupView } from "./view";

const fixture = vi.hoisted(() => ({
  compact: false,
  scrollToEnd: vi.fn(),
  onContentSizeChange: null as (() => void) | null,
}));

vi.mock("react-i18next", () => {
  const translation = {
    t: (key: string, values?: { count: number }) => (values ? `${key}(${values.count})` : key),
  };
  return { useTranslation: () => translation };
});
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => fixture.compact,
}));
// The badge and the sheet are other components; these stand-ins expose what the group
// view passes them.
vi.mock("@/components/message", () => ({
  ExpandableBadge: (props: {
    testID: string;
    label: string;
    isLoading: boolean;
    isExpanded: boolean;
    isLastInSequence: boolean;
    borderlessWhenExpanded?: boolean;
    onToggle: () => void;
    renderDetails?: () => ReactNode;
  }) => (
    <div
      data-testid={props.testID}
      data-loading={String(props.isLoading)}
      data-expanded={String(props.isExpanded)}
      data-last={String(props.isLastInSequence)}
      data-inline-details={String(props.renderDetails !== undefined)}
    >
      <button onClick={props.onToggle}>{props.label}</button>
      {props.isExpanded && props.renderDetails ? props.renderDetails() : null}
    </div>
  ),
}));
vi.mock("./sheet", () => ({
  OverviewToolCallGroupSheet: (props: {
    visible: boolean;
    summary: string;
    onClose: () => void;
    children: ReactNode;
  }) => (
    <div data-testid="group-sheet" data-visible={String(props.visible)}>
      <span data-testid="group-sheet-summary">{props.summary}</span>
      <button data-testid="group-sheet-close" onClick={props.onClose} />
      {props.children}
    </div>
  ),
}));
vi.mock("react-native", async (importOriginal) => {
  const native = await importOriginal<typeof import("react-native")>();
  const { createElement, forwardRef, useImperativeHandle } = await import("react");
  return {
    ...native,
    ScrollView: forwardRef(function ScrollViewStub(
      props: { children: ReactNode; onContentSizeChange?: () => void },
      ref,
    ) {
      useImperativeHandle(ref, () => ({ scrollToEnd: fixture.scrollToEnd }), []);
      fixture.onContentSizeChange = props.onContentSizeChange ?? null;
      return createElement("div", { "data-testid": "group-scroll" }, props.children);
    }),
  };
});

const NO_CALLS: OverviewSummary = {
  editedFileCount: 0,
  commandCount: 0,
  readFileCount: 0,
  searchCount: 0,
  otherToolCount: 0,
  paseoCallCount: 0,
};

function group(summary: Partial<OverviewSummary>, isLoading = false): OverviewToolCallGroup {
  return {
    mode: "overview",
    run: { id: "run-1", calls: [] } as unknown as OverviewToolCallGroup["run"],
    summary: { ...NO_CALLS, ...summary },
    isLoading,
  };
}

function mount(
  overrides: Partial<Parameters<typeof OverviewToolCallGroupView>[0]> & {
    summary?: Partial<OverviewSummary>;
  } = {},
) {
  const { summary, ...props } = overrides;
  const onExpandedChange = vi.fn();
  render(
    <OverviewToolCallGroupView
      group={group(summary ?? { commandCount: 2 })}
      expanded={false}
      isLastInSequence={false}
      onExpandedChange={onExpandedChange}
      {...props}
    >
      <span data-testid="call">call details</span>
    </OverviewToolCallGroupView>,
  );
  return { onExpandedChange };
}

function label(): string | null {
  return screen.getByTestId("tool-call-group").querySelector("button")!.textContent;
}

beforeEach(() => {
  fixture.compact = false;
  fixture.onContentSizeChange = null;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("OverviewToolCallGroupView summary", () => {
  it("names a single kind of call, pluralised by its count", () => {
    mount({ summary: { commandCount: 1 } });
    expect(label()).toBe("ToolCallGroup.commands.one(1)");
    cleanup();

    mount({ summary: { commandCount: 3 } });
    expect(label()).toBe("ToolCallGroup.commands.other(3)");
  });

  it("joins two kinds with the conjunction", () => {
    mount({ summary: { editedFileCount: 2, readFileCount: 1 } });

    expect(label()).toBe(
      "ToolCallGroup.editedFiles.other(2) toolCallGroup.and toolCallGroup.readFiles.one(1)",
    );
  });

  it("lists every kind present in a fixed order, with a serial conjunction", () => {
    mount({
      summary: {
        paseoCallCount: 1,
        otherToolCount: 4,
        searchCount: 2,
        readFileCount: 5,
        commandCount: 1,
        editedFileCount: 1,
      },
    });

    expect(label()).toBe(
      [
        "ToolCallGroup.editedFiles.one(1)",
        "toolCallGroup.commands.one(1)",
        "toolCallGroup.readFiles.other(5)",
        "toolCallGroup.searches.other(2)",
        "toolCallGroup.otherTools.other(4)",
        "toolCallGroup.and toolCallGroup.paseoCalls.one(1)",
      ].join(", "),
    );
  });

  it("has no summary for a group with nothing counted", () => {
    mount({ summary: {} });
    expect(label()).toBe("");
  });
});

describe("OverviewToolCallGroupView in a wide layout", () => {
  it("shows the calls inline, scrolled to the latest, once expanded", () => {
    mount({ expanded: true, isLastInSequence: true, group: group({ commandCount: 2 }, true) });

    const badge = screen.getByTestId("tool-call-group");
    expect(badge.dataset).toMatchObject({ expanded: "true", loading: "true", last: "true" });
    expect(screen.getByTestId("group-scroll").textContent).toBe("call details");
    expect(screen.queryByTestId("group-sheet")).toBeNull();

    fixture.onContentSizeChange?.();
    expect(fixture.scrollToEnd).toHaveBeenCalledWith({ animated: false });
  });

  it("asks to flip its group's expansion when the badge is pressed", () => {
    const collapsed = mount();
    expect(screen.queryByTestId("call")).toBeNull();
    fireEvent.click(screen.getByTestId("tool-call-group").querySelector("button")!);
    expect(collapsed.onExpandedChange).toHaveBeenCalledWith("run-1", true);
    cleanup();

    const expanded = mount({ expanded: true });
    fireEvent.click(screen.getByTestId("tool-call-group").querySelector("button")!);
    expect(expanded.onExpandedChange).toHaveBeenCalledWith("run-1", false);
  });
});

describe("OverviewToolCallGroupView in a compact layout", () => {
  beforeEach(() => {
    fixture.compact = true;
  });

  it("keeps the badge collapsed and shows the calls in a sheet instead", () => {
    mount({ expanded: true });

    expect(screen.getByTestId("tool-call-group").dataset).toMatchObject({
      expanded: "false",
      inlineDetails: "false",
    });
    expect(screen.getByTestId("group-sheet").dataset.visible).toBe("true");
    expect(screen.getByTestId("group-sheet-summary").textContent).toBe(
      "ToolCallGroup.commands.other(2)",
    );
    expect(screen.getByTestId("group-sheet").textContent).toContain("call details");
  });

  it("opens the sheet from the badge and collapses the group when the sheet closes", () => {
    const { onExpandedChange } = mount();
    expect(screen.getByTestId("group-sheet").dataset.visible).toBe("false");

    fireEvent.click(screen.getByTestId("tool-call-group").querySelector("button")!);
    expect(onExpandedChange).toHaveBeenLastCalledWith("run-1", true);

    fireEvent.click(screen.getByTestId("group-sheet-close"));
    expect(onExpandedChange).toHaveBeenLastCalledWith("run-1", false);
  });
});
