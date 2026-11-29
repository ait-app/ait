/** @vitest-environment jsdom */
import React, { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Text, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { Combobox, type ComboboxOption, type ComboboxProps } from "./combobox";

const sheet = vi.hoisted(() => ({
  present: vi.fn(),
  dismiss: vi.fn(),
  props: null as Record<string, unknown> | null,
}));

vi.mock("@/constants/platform", () => ({ isWeb: true, isNative: false }));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => true,
  getIsElectronRuntimeMac: () => false,
  WORKSPACE_SECONDARY_HEADER_HEIGHT: 36,
}));
// The sheet itself is a native presentation. This one records how it is driven and shows its
// content, so the combobox's own sheet body can be read; the real visibility tracker drives it.
vi.mock("./isolated-bottom-sheet-modal", async () => {
  const actual = await vi.importActual<typeof import("./isolated-bottom-sheet-modal")>(
    "./isolated-bottom-sheet-modal",
  );
  const { forwardRef, useImperativeHandle } = await import("react");
  const IsolatedBottomSheetModal = forwardRef(function Sheet(
    props: { children?: React.ReactNode } & Record<string, unknown>,
    ref,
  ) {
    sheet.props = props;
    useImperativeHandle(ref, () => ({ present: sheet.present, dismiss: sheet.dismiss }));
    return <div data-testid="sheet">{props.children}</div>;
  });
  return {
    ...actual,
    IsolatedBottomSheetModal,
    SheetVisibleFrame: ({ children }: { children: React.ReactNode }) => children,
  };
});

const OPTIONS: ComboboxOption[] = [
  { id: "main", label: "main" },
  { id: "develop", label: "develop" },
];

const onSelect = vi.fn();
const onOpenChange = vi.fn();

function Picker({
  initiallyOpen = true,
  ...props
}: Partial<ComboboxProps> & { initiallyOpen?: boolean }) {
  const anchorRef = useRef<View>(null);
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <>
      <button type="button" data-testid="open" onClick={() => setOpen(true)} />
      <Combobox
        options={OPTIONS}
        value="develop"
        onSelect={onSelect}
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next);
          setOpen(next);
        }}
        searchPlaceholder="Find a branch"
        anchorRef={anchorRef}
        {...props}
      />
    </>
  );
}

function sheetText(): string | null {
  return screen.getByTestId("sheet").textContent;
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  sheet.props = null;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("Combobox on compact screens", () => {
  it("presents a bottom sheet while open and dismisses it when closed", () => {
    render(<Picker initiallyOpen={false} />);
    expect(sheet.present).not.toHaveBeenCalled();
    expect(screen.queryByTestId("combobox-desktop-container")).toBeNull();

    fireEvent.click(screen.getByTestId("open"));
    expect(sheet.present).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByText("main"));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("main");
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(sheet.dismiss).toHaveBeenCalledOnce();
  });

  it("titles the sheet and lists the options under a search box", () => {
    render(<Picker title="Switch branch" />);

    expect(sheetText()).toBe("Switch branchmaindevelop");
    expect(screen.getByPlaceholderText("Find a branch")).toBeTruthy();
    expect(sheet.props).toMatchObject({ snapPoints: ["60%", "90%"], enablePanDownToClose: true });
  });

  it("falls back to a generic title", () => {
    render(<Picker />);

    expect(sheetText()).toBe(`${i18n.t("common.actions.select")}maindevelop`);
  });

  it("filters the options from the sheet's search box", () => {
    render(<Picker title="Switch branch" />);

    fireEvent.change(screen.getByPlaceholderText("Find a branch"), { target: { value: "mai" } });

    expect(sheetText()).toBe("Switch branchmain");
  });

  it("closes when the sheet is swiped away", () => {
    render(<Picker />);

    const onDismiss = sheet.props?.onDismiss;
    if (typeof onDismiss !== "function") throw new Error("The sheet was given no onDismiss");
    act(() => onDismiss());

    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("uses the caller's header in place of the title and search box", () => {
    const onBack = vi.fn();
    render(
      <Picker header={{ title: "Pick a model", back: { onPress: onBack, label: "Providers" } }} />,
    );

    expect(sheetText()).toContain("Pick a model");
    expect(screen.queryByPlaceholderText("Find a branch")).toBeNull();
    fireEvent.click(screen.getByTestId("sheet-header-back"));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("shows the caller's own content and footer, without a search box", () => {
    render(
      <Picker title="Branches" footer={<Text>2 branches</Text>} mobileChildrenScrollEnabled={false}>
        <Text>custom body</Text>
      </Picker>,
    );

    expect(sheetText()).toBe("Branchescustom body2 branches");
    expect(screen.queryByPlaceholderText("Find a branch")).toBeNull();
  });

  it("passes the presentation style through to the sheet", () => {
    render(<Picker presentation="replace" />);

    expect(sheet.props?.presentation).toBe("replace");
  });
});
