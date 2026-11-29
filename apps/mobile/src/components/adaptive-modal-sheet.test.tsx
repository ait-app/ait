/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RefreshCw } from "lucide-react-native";
import { Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import {
  AdaptiveModalSheet,
  InlineHeaderView,
  SheetBackground,
  SheetHandle,
  SheetHeaderIconButton,
  type SheetHeader,
} from "@/components/adaptive-modal-sheet";

interface SheetModalProps {
  children: ReactNode;
  snapPoints: string[];
  onDismiss: () => void;
  enablePanDownToClose: boolean;
  presentation?: string;
}

const mocks = vi.hoisted(() => ({
  compact: false,
  sheet: null as null | Record<string, unknown>,
  visibility: null as null | { visible: boolean; isEnabled?: boolean },
  sheetDismissed: vi.fn(),
}));

vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => mocks.compact,
}));
vi.mock("@/hooks/use-keyboard-visibility", () => ({ useKeyboardVisibility: () => false }));
// The compact presentation is a native bottom sheet: its content is shown inline here, with the
// props the sheet was given kept for the test.
vi.mock("@/components/ui/isolated-bottom-sheet-modal", () => ({
  useIsolatedBottomSheetVisibility: (input: { visible: boolean; isEnabled?: boolean }) => {
    mocks.visibility = input;
    return {
      sheetRef: { current: null },
      handleSheetChange: () => {},
      handleSheetDismiss: mocks.sheetDismissed,
    };
  },
  IsolatedBottomSheetModal: (props: SheetModalProps) => {
    mocks.sheet = props as unknown as Record<string, unknown>;
    return (
      <section data-testid="bottom-sheet">
        <button onClick={props.onDismiss}>swipe down</button>
        {props.children}
      </section>
    );
  },
  SheetVisibleFrame: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => (
    <>
      {children}
      {footer}
    </>
  ),
}));
vi.mock("@gorhom/bottom-sheet", () => ({
  BottomSheetHandle: ({
    children,
    accessible,
    style,
  }: {
    children?: ReactNode;
    accessible?: boolean;
    style?: { paddingHorizontal?: number };
  }) => (
    <div
      data-testid="sheet-handle"
      data-accessible={String(accessible ?? true)}
      data-flush={String(style?.paddingHorizontal === 0)}
    >
      {children}
    </div>
  ),
}));

function renderSheet(props: Partial<Parameters<typeof AdaptiveModalSheet>[0]> = {}) {
  const onClose = vi.fn();
  const element = (overrides: Partial<Parameters<typeof AdaptiveModalSheet>[0]> = {}) => (
    <AdaptiveModalSheet
      header={{ title: "Rename workspace" }}
      visible
      onClose={onClose}
      testID="sheet"
      {...props}
      {...overrides}
    >
      <Text>Sheet body</Text>
    </AdaptiveModalSheet>
  );
  const view = render(element());
  return {
    onClose,
    update: (overrides: Partial<Parameters<typeof AdaptiveModalSheet>[0]>) =>
      view.rerender(element(overrides)),
  };
}

beforeEach(() => {
  mocks.compact = false;
  mocks.sheet = null;
  mocks.sheetDismissed.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("adaptive modal sheet on desktop", () => {
  it("presents a modal dialog with its title, body and footer", () => {
    renderSheet({ footer: <Text>Footer actions</Text> });
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.textContent).toBe("Rename workspaceSheet bodyFooter actions");
    expect(screen.getByTestId("sheet").contains(dialog)).toBe(true);
    expect(screen.queryByTestId("bottom-sheet")).toBeNull();
  });

  it("closes from the header button, the backdrop and Escape", () => {
    const { onClose } = renderSheet();
    fireEvent.click(screen.getByLabelText("Close"));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText("Dismiss"));
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(3);
    fireEvent.keyDown(document.body, { key: "Enter" });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("renders nothing while hidden", () => {
    renderSheet({ visible: false });
    expect(screen.queryByTestId("sheet")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("fades out before unmounting and then reports the dismissal", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const view = renderSheet({ onDismiss });
    expect(screen.getByTestId("sheet").style.opacity).toBe("1");
    view.update({ visible: false });
    expect(screen.getByTestId("sheet").style.opacity).toBe("0");
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(159); // virtual time
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1); // virtual time
    });
    expect(screen.queryByTestId("sheet")).toBeNull();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("stays up when it is shown again during the fade", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const view = renderSheet({ onDismiss });
    view.update({ visible: false });
    act(() => {
      vi.advanceTimersByTime(100); // virtual time
    });
    view.update({ visible: true });
    act(() => {
      vi.advanceTimersByTime(1000); // virtual time
    });
    expect(screen.getByTestId("sheet").style.opacity).toBe("1");
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("applies the caller's card size and keeps a static body when asked", () => {
    renderSheet({ desktopMaxWidth: 720, desktopHeight: 480, scrollable: false });
    const dialog = screen.getByRole("dialog");
    expect(dialog.style.maxWidth).toBe("720px");
    expect(dialog.style.height).toBe("480px");
    expect(dialog.textContent).toBe("Rename workspaceSheet body");
  });
});

describe("sheet header", () => {
  it("shows a back button, leading slot, subtitle and actions around the title", () => {
    const onBack = vi.fn();
    const onAction = vi.fn();
    const header: SheetHeader = {
      title: "Choose model",
      subtitle: <Text>Claude</Text>,
      leading: <Text>★</Text>,
      back: { onPress: onBack },
      actions: (
        <SheetHeaderIconButton
          icon={RefreshCw}
          accessibilityLabel="Refresh models"
          onPress={onAction}
          testID="refresh-models"
        />
      ),
    };
    renderSheet({ header });
    expect(screen.getByRole("dialog").textContent).toBe("★Choose modelClaudeSheet body");
    const back = screen.getByTestId("sheet-header-back");
    expect(back.getAttribute("aria-label")).toBe("Back");
    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledOnce();
    const action = screen.getByTestId("refresh-models");
    expect(action.getAttribute("aria-label")).toBe("Refresh models");
    fireEvent.click(action);
    expect(onAction).toHaveBeenCalledOnce();
  });

  it.each([
    [{ label: "Providers" }, "Providers"],
    [{ label: "Providers", accessibilityLabel: "Back to providers" }, "Back to providers"],
  ])("labels the back button from %o", (back, label) => {
    renderSheet({ header: { title: "Models", back: { onPress: vi.fn(), ...back } } });
    expect(screen.getByTestId("sheet-header-back").getAttribute("aria-label")).toBe(label);
  });

  it("offers a search field that reports what is typed, focus and blur", () => {
    const search = { onChange: vi.fn(), onFocus: vi.fn(), onBlur: vi.fn(), testID: "search" };
    const view = renderSheet({ header: { title: "Models", search } });
    const field = screen.getByTestId("search") as HTMLInputElement;
    expect(field.getAttribute("placeholder")).toBe("Search");
    fireEvent.focus(field);
    expect(search.onFocus).toHaveBeenCalledOnce();
    fireEvent.change(field, { target: { value: "son" } });
    expect(search.onChange).toHaveBeenLastCalledWith("son");
    fireEvent.blur(field);
    expect(search.onBlur).toHaveBeenCalledOnce();

    view.update({
      header: { title: "Models", search: { ...search, placeholder: "Find a model" } },
    });
    expect(screen.getByTestId("search").getAttribute("placeholder")).toBe("Find a model");
  });
});

describe("inline header", () => {
  it("renders nothing for a header that is only a title", () => {
    const { container } = render(<InlineHeaderView header={{ title: "Models" }} />);
    expect(container.innerHTML).toBe("");
  });

  it("shows the title row once there is something beside the title", () => {
    const onBack = vi.fn();
    const { container } = render(
      <InlineHeaderView
        header={{
          title: "Models",
          back: { onPress: onBack, label: "Providers" },
          leading: <Text>★</Text>,
          actions: <Text>Refresh</Text>,
        }}
      />,
    );
    expect(container.textContent).toBe("★ModelsRefresh");
    const back = screen.getByTestId("sheet-header-back");
    expect(back.getAttribute("aria-label")).toBe("Providers");
    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("shows only the search field for a searchable header with nothing else", () => {
    const onChange = vi.fn();
    const { container } = render(
      <InlineHeaderView header={{ title: "Models", search: { onChange, testID: "inline" } }} />,
    );
    // The title belongs to the surrounding surface in this layout.
    expect(container.textContent).toBe("");
    const field = screen.getByTestId("inline");
    expect(field.getAttribute("placeholder")).toBe("Search");
    fireEvent.change(field, { target: { value: "opus" } });
    expect(onChange).toHaveBeenCalledWith("opus");
  });
});

describe("adaptive modal sheet on compact screens", () => {
  beforeEach(() => {
    mocks.compact = true;
  });

  it("presents a bottom sheet with the header, body and footer", () => {
    const { onClose } = renderSheet({ footer: <Text>Footer actions</Text> });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("bottom-sheet").textContent).toBe(
      "swipe downRename workspaceSheet bodyFooter actions",
    );
    expect(screen.getByTestId("sheet").textContent).toBe("Rename workspace");
    expect(mocks.visibility).toMatchObject({ visible: true, isEnabled: true });
    expect(mocks.sheet).toMatchObject({
      snapPoints: ["65%", "90%"],
      enablePanDownToClose: true,
    });
    fireEvent.click(screen.getByLabelText("Close"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("uses the caller's snap points, presentation and static body", () => {
    renderSheet({ snapPoints: ["40%"], presentation: "replace", scrollable: false });
    expect(mocks.sheet).toMatchObject({ snapPoints: ["40%"], presentation: "replace" });
    expect(screen.getByTestId("bottom-sheet").textContent).toBe(
      "swipe downRename workspaceSheet body",
    );
  });

  it("reports a swipe dismissal to the sheet stack and to the caller", () => {
    const onDismiss = vi.fn();
    renderSheet({ onDismiss });
    fireEvent.click(screen.getByText("swipe down"));
    expect(mocks.sheetDismissed).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("does not run the desktop fade when hidden", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const view = renderSheet({ onDismiss });
    view.update({ visible: false });
    act(() => {
      vi.advanceTimersByTime(1000); // virtual time
    });
    expect(mocks.visibility).toMatchObject({ visible: false });
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

describe("bottom sheet chrome", () => {
  it("draws the sheet surface with rounded top corners in the sheet colour", () => {
    const { container } = render(
      <SheetBackground
        style={{ opacity: 0.5 }}
        pointerEvents="none"
        animatedIndex={{} as never}
        animatedPosition={{} as never}
      />,
    );
    const surface = container.firstElementChild as HTMLElement;
    expect(surface.style.opacity).toBe("0.5");
    expect(surface.style.borderTopLeftRadius).not.toBe("");
    expect(surface.style.borderTopLeftRadius).toBe(surface.style.borderTopRightRadius);
    expect(surface.style.backgroundColor).not.toBe("");
  });

  it("is a plain drag handle without content", () => {
    render(<SheetHandle animatedIndex={{} as never} animatedPosition={{} as never} />);
    const handle = screen.getByTestId("sheet-handle");
    expect(handle.dataset.accessible).toBe("true");
    expect(handle.dataset.flush).toBe("false");
    expect(handle.textContent).toBe("");
  });

  it("carries a header inside the handle so the header drags the sheet", () => {
    render(
      <SheetHandle animatedIndex={{} as never} animatedPosition={{} as never}>
        <Text>Draggable header</Text>
      </SheetHandle>,
    );
    const handle = screen.getByTestId("sheet-handle");
    expect(handle.textContent).toBe("Draggable header");
    // The header keeps its own semantics instead of the handle's slider role.
    expect(handle.dataset.accessible).toBe("false");
    expect(handle.dataset.flush).toBe("true");
  });
});
