/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { DropdownMenu, useDropdownMenuClose } from "../dropdown-menu";
import { RetainedPanelActiveContext } from "@/hooks/use-retained-panel-active";
import { useMenuContext } from "./menu-context";
import { MenuItem } from "./menu-item";
import { MenuRoot } from "./menu-root";
import { MenuSubTrigger } from "./menu-sub";
import { MenuSurface, useMenuSurface, type MenuPageDefinition } from "./menu-surface";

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
  vi.restoreAllMocks();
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

function pointerEnter(node: Element) {
  act(() => {
    fireEvent(node, new MouseEvent("pointerover", { bubbles: true, relatedTarget: null }));
  });
}

function pointerLeave(node: Element) {
  act(() => {
    fireEvent(node, new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body }));
  });
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms); // virtual time
  });
}

function HoverMenu({ pages = PAGES }: { pages?: readonly MenuPageDefinition[] }) {
  return (
    <MenuRoot defaultOpen>
      <MenuSurface pages={pages} testID="menu">
        <MenuSubTrigger id={pages[0]!.id} testID="grouping">
          Grouping
        </MenuSubTrigger>
        <MenuItem>Refresh</MenuItem>
      </MenuSurface>
    </MenuRoot>
  );
}

describe("MenuSurface hover intent", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens a flyout after the pointer rests on its row, and closes it after a grace", () => {
    render(<HoverMenu />);

    pointerEnter(screen.getByTestId("grouping"));
    advance(89);
    expect(screen.queryByText("By host")).toBeNull();
    advance(1);
    expect(screen.getByTestId("menu-grouping").textContent).toBe("By host");

    pointerLeave(screen.getByTestId("grouping"));
    advance(259);
    expect(screen.queryByText("By host")).not.toBeNull();
    advance(1);
    expect(screen.queryByText("By host")).toBeNull();
    expect(screen.getByText("Refresh")).toBeTruthy();
  });

  it("keeps the flyout open when the pointer crosses into it", () => {
    render(<HoverMenu />);
    pointerEnter(screen.getByTestId("grouping"));
    advance(90);

    pointerLeave(screen.getByTestId("grouping"));
    pointerEnter(screen.getByText("By host"));
    advance(500);
    expect(screen.queryByText("By host")).not.toBeNull();

    pointerLeave(screen.getByText("By host"));
    advance(260);
    expect(screen.queryByText("By host")).toBeNull();
  });

  it("never opens for a pointer that only passes over the row", () => {
    render(<HoverMenu />);

    pointerEnter(screen.getByTestId("grouping"));
    pointerLeave(screen.getByTestId("grouping"));
    pointerLeave(screen.getByTestId("grouping"));
    advance(1_000);

    expect(screen.queryByText("By host")).toBeNull();
  });

  it("leaves a page that takes typed input to presses alone", () => {
    const pages = [{ ...PAGES[0]!, hoverIntent: false }];
    render(<HoverMenu pages={pages} />);

    pointerEnter(screen.getByTestId("grouping"));
    advance(500);
    expect(screen.queryByText("By host")).toBeNull();

    fireEvent.click(screen.getByTestId("grouping"));
    expect(screen.getByText("By host")).toBeTruthy();

    pointerLeave(screen.getByText("By host"));
    pointerLeave(screen.getByTestId("grouping"));
    advance(1_000);
    expect(screen.getByText("By host")).toBeTruthy();
  });
});

describe("MenuSurface boundaries", () => {
  it("closes from its backdrop", () => {
    render(<Menu />);
    expect(screen.getByText("Refresh")).toBeTruthy();

    fireEvent.click(screen.getByTestId("menu-backdrop"));

    expect(screen.queryByText("Refresh")).toBeNull();
  });

  it("renders nothing inside a hidden retained panel", () => {
    render(
      <RetainedPanelActiveContext.Provider value={false}>
        <Menu />
      </RetainedPanelActiveContext.Provider>,
    );

    expect(screen.queryByText("Refresh")).toBeNull();
  });

  it("drops a flyout whose trigger is not on the page", () => {
    render(
      <MenuRoot defaultOpen>
        <MenuSurface pages={PAGES} testID="menu">
          <MenuItem>Refresh</MenuItem>
        </MenuSurface>
        <OpenSub id="grouping" />
      </MenuRoot>,
    );

    expect(screen.getByText("Refresh")).toBeTruthy();
    expect(screen.queryByText("By host")).toBeNull();
  });

  it("insists its parts sit inside a surface", () => {
    function Orphan() {
      useMenuSurface("Orphan");
      return null;
    }
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => render(<Orphan />)).toThrow("Orphan must be used within <MenuSurface />");
  });
});

/** Opens a submenu once, on mount, as a trigger elsewhere on the page would. */
function OpenSub({ id }: { id: string }) {
  const menu = useMenuContext("OpenSub");
  const opened = React.useRef(false);
  React.useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    menu.openSub({ id, depth: 0 });
  }, [id, menu]);
  return null;
}
