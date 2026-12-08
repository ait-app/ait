/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolCallDetail } from "@ait/protocol/agent-types";
import type { ToolCallItem } from "@/types/stream";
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
vi.mock("@/components/tool-call-details", () => ({
  ToolCallDetailsContent: (props: { toolName: string; errorText?: string }) => (
    <div data-testid="step-detail">
      {props.toolName}
      {props.errorText ?? ""}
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

function call(
  id: string,
  detail: ToolCallDetail,
  options: { name?: string; status?: "running" | "completed" | "failed" } = {},
): ToolCallItem {
  const status = options.status ?? "completed";
  return {
    kind: "tool_call",
    id,
    timestamp: new Date(0),
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: id,
        name: options.name ?? detail.type,
        status,
        error: status === "failed" ? "exit 1" : null,
        detail,
      },
    },
  };
}

const CALLS: ToolCallItem[] = [
  call("read-1", { type: "read", filePath: "/repo/src/checkout/format.ts", content: "x" }),
  call("edit-1", {
    type: "edit",
    filePath: "/repo/src/checkout/format.ts",
    oldString: "a\nold\nc",
    newString: "a\nnew\nnewer\nc",
  }),
  call("run-1", { type: "shell", command: "npm test -- checkout", output: "ok" }),
];

function group(
  summary: Partial<OverviewSummary>,
  isLoading = false,
  calls: ToolCallItem[] = CALLS,
): OverviewToolCallGroup {
  return {
    mode: "overview",
    run: { id: "run-1", calls } as unknown as OverviewToolCallGroup["run"],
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

function steps(): HTMLElement[] {
  return screen.getAllByTestId("tool-call-group-step");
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
  beforeEach(() => {
    fixture.compact = true;
  });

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
  it("heads the card with the step count and, while collapsed, what the steps did", () => {
    mount({ summary: { commandCount: 1 } });

    const header = screen.getByTestId("tool-call-group-header");
    expect(header.textContent).toBe("toolCallGroup.steps.other(3)ToolCallGroup.commands.one(1)");
    expect(screen.queryByTestId("tool-call-group-step")).toBeNull();
    cleanup();

    mount({ group: group({ readFileCount: 1 }, false, CALLS.slice(0, 1)) });
    expect(screen.getByTestId("tool-call-group-header").textContent).toContain(
      "toolCallGroup.steps.one(1)",
    );
  });

  it("lists one row per call with its verb, its path relative to the cwd, and edit line counts", () => {
    mount({ expanded: true, cwd: "/repo" });

    const rows = steps();
    expect(rows.map((row) => row.textContent)).toEqual([
      "toolCallGroup.verbs.readsrc/checkout/format.ts",
      "toolCallGroup.verbs.editsrc/checkout/format.ts+2-1",
      "toolCallGroup.verbs.runnpm test -- checkout",
    ]);
    expect(screen.getAllByTestId("tool-call-group-step-lines")).toHaveLength(1);
    expect(screen.getByTestId("tool-call-group-header").textContent).toBe(
      "toolCallGroup.steps.other(3)",
    );
  });

  it("names a call without a verb by its tool name", () => {
    mount({
      expanded: true,
      group: group({ otherToolCount: 1 }, false, [
        call("mcp-1", { type: "unknown", input: null, output: null }, { name: "Lint" }),
      ]),
    });

    expect(steps()[0]?.textContent).toBe("Lint");
  });

  it("opens and closes a call's full detail from its row", () => {
    mount({ expanded: true });
    expect(screen.queryByTestId("step-detail")).toBeNull();

    fireEvent.click(steps()[2]!);
    expect(screen.getByTestId("step-detail").textContent).toBe("shell");

    fireEvent.click(steps()[2]!);
    expect(screen.queryByTestId("step-detail")).toBeNull();
  });

  it("shows the spinner while a call runs and follows new steps until a detail is open", () => {
    mount({ expanded: true, isLastInSequence: true, group: group({ commandCount: 2 }, true) });

    expect(screen.getByTestId("tool-call-group-loading")).toBeTruthy();
    fixture.onContentSizeChange?.();
    expect(fixture.scrollToEnd).toHaveBeenCalledWith({ animated: false });

    fixture.scrollToEnd.mockClear();
    fireEvent.click(steps()[0]!);
    fixture.onContentSizeChange?.();
    expect(fixture.scrollToEnd).not.toHaveBeenCalled();
  });

  it("asks to flip its group's expansion when the header is pressed", () => {
    const collapsed = mount();
    expect(screen.queryByTestId("call")).toBeNull();
    fireEvent.click(screen.getByTestId("tool-call-group-header"));
    expect(collapsed.onExpandedChange).toHaveBeenCalledWith("run-1", true);
    cleanup();

    const expanded = mount({ expanded: true });
    expect(screen.queryByTestId("call")).toBeNull();
    fireEvent.click(screen.getByTestId("tool-call-group-header"));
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
