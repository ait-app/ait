/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { DropdownMenu, useDropdownMenuClose } from "../dropdown-menu";
import { useMenuContext } from "./menu-context";
import { MenuItem } from "./menu-item";
import { MenuRoot } from "./menu-root";
import { MenuSubTrigger } from "./menu-sub";
import { MenuSurface } from "./menu-surface";

const env = vi.hoisted(() => ({ compact: false }));

vi.mock("@/constants/platform", () => ({ isWeb: true, isNative: false }));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => env.compact,
  getIsElectronRuntimeMac: () => false,
  WORKSPACE_SECONDARY_HEADER_HEIGHT: 36,
}));
// The sheet is a native presentation; show what it holds so the pages inside it can be read.
vi.mock("@gorhom/bottom-sheet", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@gorhom/bottom-sheet");
  const { forwardRef } = await import("react");
  return {
    ...actual,
    BottomSheetModal: forwardRef(function Sheet(props: { children?: React.ReactNode }, _ref) {
      return <div data-testid="sheet">{props.children}</div>;
    }),
  };
});

const onGroupByHost = vi.fn();
const PAGES = [
  {
    id: "grouping",
    title: "Grouping",
    content: <MenuItem onSelect={onGroupByHost}>By host</MenuItem>,
  },
];

function Menu({ compactMode }: { compactMode?: "sheet" }) {
  return (
    <MenuRoot defaultOpen compactMode={compactMode}>
      <MenuSurface pages={PAGES} sheetTitle="Display" testID="menu">
        <MenuSubTrigger id="grouping" value="Project" testID="grouping">
          Grouping
        </MenuSubTrigger>
        <MenuItem>Refresh</MenuItem>
      </MenuSurface>
    </MenuRoot>
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  env.compact = false;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("MenuSurface as a popover", () => {
  it("opens a submenu's page in a flyout beside the root page, which stays put", () => {
    render(<Menu />);
    expect(screen.getByTestId("grouping").textContent).toBe("GroupingProject");
    expect(screen.queryByText("By host")).toBeNull();
    expect(screen.queryByText("Display")).toBeNull();

    fireEvent.click(screen.getByTestId("grouping"));

    expect(screen.getByTestId("menu-grouping").textContent).toBe("By host");
    expect(screen.getByText("Refresh")).toBeTruthy();
  });

  it("runs a flyout row's action and closes the whole menu", () => {
    render(<Menu />);
    fireEvent.click(screen.getByTestId("grouping"));

    fireEvent.click(screen.getByText("By host"));

    expect(onGroupByHost).toHaveBeenCalledOnce();
    expect(screen.queryByText("By host")).toBeNull();
    expect(screen.queryByText("Refresh")).toBeNull();
  });
});

describe("MenuSurface as a sheet", () => {
  beforeEach(() => {
    env.compact = true;
  });

  it("shows one page at a time under a header, with Back on a sub page", () => {
    render(<Menu compactMode="sheet" />);
    const sheet = screen.getByTestId("sheet");
    expect(sheet.textContent).toBe("DisplayGroupingProjectRefresh");
    expect(screen.queryByTestId("menu-sheet-back")).toBeNull();

    fireEvent.click(screen.getByTestId("grouping"));
    expect(sheet.textContent).toBe("GroupingBy host");

    fireEvent.click(screen.getByTestId("menu-sheet-back"));
    expect(sheet.textContent).toBe("DisplayGroupingProjectRefresh");
  });
});

describe("useDropdownMenuClose", () => {
  it("closes the menu it is used in", () => {
    let close = () => {};
    let open = false;
    function Probe() {
      close = useDropdownMenuClose();
      open = useMenuContext("Probe").open;
      return null;
    }
    render(
      <DropdownMenu defaultOpen>
        <Probe />
      </DropdownMenu>,
    );
    expect(open).toBe(true);

    act(() => close());

    expect(open).toBe(false);
  });
});
