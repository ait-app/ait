/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolCallDetail } from "@ait/protocol/agent-types";
import {
  ToolCallSheetProvider,
  useToolCallSheet,
  useToolCallSheetContextBridge,
} from "./tool-call-sheet";

interface SheetProps {
  children?: React.ReactNode;
  snapPoints: string[];
  enablePanDownToClose: boolean;
  onDismiss: () => void;
}

const h = vi.hoisted(() => ({
  sheet: null as SheetProps | null,
  visible: false,
  dismissHandled: vi.fn(),
  details: null as Record<string, unknown> | null,
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
// The native bottom sheet is replaced by a host that shows its children while it is visible.
vi.mock("@/components/ui/isolated-bottom-sheet-modal", () => ({
  IsolatedBottomSheetModal: (props: SheetProps) => {
    h.sheet = props;
    return (
      <div data-testid="sheet" data-visible={String(h.visible)}>
        {props.children}
      </div>
    );
  },
  useIsolatedBottomSheetVisibility: ({ visible }: { visible: boolean }) => {
    h.visible = visible;
    return { sheetRef: () => {}, handleSheetChange: vi.fn(), handleSheetDismiss: h.dismissHandled };
  },
}));
vi.mock("./tool-call-details", () => ({
  ToolCallDetailsContent: (props: Record<string, unknown>) => {
    h.details = props;
    return <div data-testid="details" />;
  },
}));

function ToolIcon({ size, color }: { size?: number; color?: string }) {
  return <span data-testid="tool-icon" data-size={size} data-color={color} />;
}

const detail = { type: "shell", command: "ls" } as unknown as ToolCallDetail;

function OpenButton({ label = "open" }: { label?: string }) {
  const { openToolCall } = useToolCallSheet();
  return (
    <button
      type="button"
      onClick={() =>
        openToolCall({
          toolName: "shell",
          displayName: "Run command",
          detail,
          errorText: "exit 1",
          icon: ToolIcon,
          showLoadingSkeleton: true,
        })
      }
    >
      {label}
    </button>
  );
}

beforeEach(() => {
  h.sheet = null;
  h.visible = false;
  h.details = null;
  vi.clearAllMocks();
});

afterEach(cleanup);

describe("tool call sheet", () => {
  it("refuses to be used outside its provider", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<OpenButton />)).toThrow(
      "useToolCallSheet must be used within a ToolCallSheetProvider",
    );
    error.mockRestore();
  });

  it("stays closed and empty until a tool call is opened", () => {
    render(
      <ToolCallSheetProvider>
        <OpenButton />
      </ToolCallSheetProvider>,
    );
    expect(screen.getByTestId("sheet").getAttribute("data-visible")).toBe("false");
    expect(screen.queryByTestId("details")).toBeNull();
    expect(h.sheet).toMatchObject({ snapPoints: ["60%", "95%"], enablePanDownToClose: true });
  });

  it("opens with the tool's title, icon and details", () => {
    render(
      <ToolCallSheetProvider>
        <OpenButton />
      </ToolCallSheetProvider>,
    );
    fireEvent.click(screen.getByText("open"));
    expect(screen.getByTestId("sheet").getAttribute("data-visible")).toBe("true");
    expect(screen.getByText("Run command")).toBeTruthy();
    expect(screen.getByTestId("tool-icon").getAttribute("data-size")).toBe("20");
    expect(screen.getByTestId("tool-icon").getAttribute("data-color")).toBe("#111111");
    expect(h.details).toEqual({
      toolName: "shell",
      detail,
      errorText: "exit 1",
      fillAvailableHeight: true,
      showLoadingSkeleton: true,
    });
  });

  it("closes from the close button but keeps its content until the sheet has dismissed", () => {
    render(
      <ToolCallSheetProvider>
        <OpenButton />
      </ToolCallSheetProvider>,
    );
    fireEvent.click(screen.getByText("open"));
    const close = screen.getByTestId("tool-call-sheet-close");
    expect(close.getAttribute("aria-label")).toBe("common.actions.close");

    fireEvent.click(close);
    expect(screen.getByTestId("sheet").getAttribute("data-visible")).toBe("false");
    // The content stays during the closing animation.
    expect(screen.getByText("Run command")).toBeTruthy();

    act(() => h.sheet?.onDismiss());
    expect(h.dismissHandled).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Run command")).toBeNull();
    expect(screen.queryByTestId("details")).toBeNull();
  });

  it("bridges the sheet context into a detached tree", () => {
    function Bridged() {
      const bridge = useToolCallSheetContextBridge();
      return <div data-testid="detached">{bridge(<OpenButton label="open from sheet" />)}</div>;
    }
    render(
      <ToolCallSheetProvider>
        <Bridged />
      </ToolCallSheetProvider>,
    );
    fireEvent.click(screen.getByText("open from sheet"));
    expect(screen.getByTestId("sheet").getAttribute("data-visible")).toBe("true");
    expect(screen.getByText("Run command")).toBeTruthy();
  });
});
