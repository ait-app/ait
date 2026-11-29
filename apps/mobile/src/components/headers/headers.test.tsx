// @vitest-environment jsdom
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { selectIsAgentListOpen, usePanelStore } from "@/stores/panel-store";
import { BackHeader } from "./back-header";
import { CompactHeader } from "./compact-header";
import { HeaderIconBadge } from "./header-icon-badge";
import { HeaderToggleButton } from "./header-toggle-button";
import { MenuHeader, SidebarMenuToggle, WindowSidebarMenuToggle } from "./menu-header";
import { ScreenHeader } from "./screen-header";

const shell = vi.hoisted(() => ({
  compact: false,
  ownsTopLeft: true,
  windowControlsTopLeft: false,
  os: "mac" as "mac" | "non-mac",
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => shell.compact,
}));
vi.mock("@/desktop/desktop-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/desktop/desktop-window")>()),
  useOwnsWindowChromeCorner: () => shell.ownsTopLeft,
  useHasWindowChromeObstruction: () => shell.windowControlsTopLeft,
}));
vi.mock("@/utils/shortcut-platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/shortcut-platform")>()),
  getShortcutOs: () => shell.os,
}));
vi.mock("@/composer/dock", () => ({
  ComposerDockBackground: ({ children, testID }: { children: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("@/components/desktop/titlebar-drag-region", () => ({ TitlebarDragRegion: () => null }));

const initialPanels = usePanelStore.getState();

beforeEach(async () => {
  await i18n.changeLanguage("en");
  shell.compact = false;
  shell.ownsTopLeft = true;
  shell.windowControlsTopLeft = false;
  shell.os = "mac";
});
afterEach(() => {
  cleanup();
  usePanelStore.setState(initialPanels);
});

function menuButton(): HTMLElement {
  return screen.getByTestId("menu-button");
}
function sidebarOpen(isCompact: boolean): boolean {
  return selectIsAgentListOpen(usePanelStore.getState(), { isCompact });
}

describe("sidebar menu toggle", () => {
  it("opens and closes the phone sidebar and says which it will do", () => {
    shell.compact = true;
    render(<MenuHeader title="Sessions" />);
    expect(screen.getByText("Sessions")).toBeTruthy();
    const wasOpen = sidebarOpen(true);
    expect(menuButton().getAttribute("aria-label")).toBe(wasOpen ? "Close menu" : "Open menu");
    expect(menuButton().getAttribute("aria-expanded")).toBe(String(wasOpen));

    fireEvent.click(menuButton());
    expect(sidebarOpen(true)).toBe(!wasOpen);
    expect(menuButton().getAttribute("aria-label")).toBe(wasOpen ? "Open menu" : "Close menu");
    expect(menuButton().getAttribute("aria-expanded")).toBe(String(!wasOpen));
  });

  it("toggles the desktop sidebar from the pane that owns the window's top-left corner", () => {
    render(<SidebarMenuToggle />);
    const wasOpen = sidebarOpen(false);
    fireEvent.click(menuButton());
    expect(sidebarOpen(false)).toBe(!wasOpen);
    fireEvent.click(menuButton());
    expect(sidebarOpen(false)).toBe(wasOpen);
  });

  it("is left out of desktop panes that do not own the top-left corner", () => {
    shell.ownsTopLeft = false;
    render(<MenuHeader title="Sessions" />);
    expect(screen.queryByTestId("menu-button")).toBeNull();
    expect(screen.getByText("Sessions")).toBeTruthy();
  });

  it("gives way to the window controls when they sit in that corner", () => {
    shell.windowControlsTopLeft = true;
    render(<SidebarMenuToggle />);
    expect(screen.queryByTestId("menu-button")).toBeNull();
  });

  it("is always available from the window chrome itself", () => {
    shell.ownsTopLeft = false;
    shell.windowControlsTopLeft = true;
    render(<WindowSidebarMenuToggle />);
    const wasOpen = sidebarOpen(false);
    fireEvent.click(menuButton());
    expect(sidebarOpen(false)).toBe(!wasOpen);
  });

  it.each([
    ["mac", "B"],
    ["non-mac", "."],
  ] as const)("names the %s shortcut in its tooltip", async (os, key) => {
    shell.os = os;
    render(<SidebarMenuToggle />);
    fireEvent.mouseEnter(menuButton());
    const tooltip = await screen.findByTestId("menu-button-tooltip");
    expect(tooltip.textContent).toContain("Toggle sidebar");
    expect(tooltip.textContent).toContain(key);
  });
});

describe("HeaderToggleButton", () => {
  it("does not fire while disabled", () => {
    const onPress = vi.fn();
    const view = render(
      <HeaderToggleButton
        disabled
        onPress={onPress}
        testID="toggle"
        tooltipKeys={["mod", "E"]}
        tooltipLabel="Toggle explorer"
        tooltipSide="left"
      >
        <Text>icon</Text>
      </HeaderToggleButton>,
    );
    fireEvent.click(screen.getByTestId("toggle"));
    expect(onPress).not.toHaveBeenCalled();
    // Without an expanded state there is nothing to announce.
    expect(screen.getByTestId("toggle").hasAttribute("aria-expanded")).toBe(false);

    view.rerender(
      <HeaderToggleButton
        onPress={onPress}
        testID="toggle"
        tooltipKeys={["mod", "E"]}
        tooltipLabel="Toggle explorer"
        tooltipSide="left"
      >
        <Text>icon</Text>
      </HeaderToggleButton>,
    );
    fireEvent.click(screen.getByTestId("toggle"));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe("CompactHeader", () => {
  it("lays out the menu button, title, subtitle and actions", () => {
    shell.compact = true;
    render(
      <CompactHeader
        actions={<Text>action</Text>}
        subtitle={<Text>main branch</Text>}
        title="Workspace"
        titleTestID="title"
      />,
    );
    expect(menuButton()).toBeTruthy();
    expect(screen.getByTestId("title").textContent).toBe("Workspace");
    expect(screen.getByText("main branch")).toBeTruthy();
    expect(screen.getByText("action")).toBeTruthy();
  });

  it("shows a placeholder in place of the title and subtitle while loading", () => {
    shell.compact = true;
    render(
      <CompactHeader
        loading
        subtitle={<Text>main branch</Text>}
        title="Workspace"
        titleTestID="title"
      />,
    );
    expect(screen.queryByTestId("title")).toBeNull();
    expect(screen.queryByText("main branch")).toBeNull();
    expect(menuButton()).toBeTruthy();
  });

  it("renders a subtitle on its own when there is no title", () => {
    shell.compact = true;
    render(<CompactHeader subtitle={<Text>only line</Text>} titleTestID="title" />);
    expect(screen.queryByTestId("title")).toBeNull();
    expect(screen.getByText("only line")).toBeTruthy();
  });
});

describe("ScreenHeader and BackHeader", () => {
  it("places the left and right clusters inside the shared header frame", () => {
    render(
      <ScreenHeader left={<Text>left side</Text>} right={<Text>right side</Text>} borderless />,
    );
    const header = screen.getByTestId("composer-dock-header");
    expect(header.textContent).toBe("left sideright side");
  });

  it("goes back from the back button and shows the title beside it", () => {
    const onBack = vi.fn();
    shell.compact = true;
    render(<BackHeader onBack={onBack} title="Settings" />);
    expect(screen.getByText("Settings")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Back"));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("renders a back button alone when the screen has no title", () => {
    render(<BackHeader onBack={() => {}} />);
    expect(screen.getByTestId("composer-dock-header").textContent).toBe("");
    expect(screen.getByLabelText("Back")).toBeTruthy();
  });

  it("holds a decorative header icon in a slot that is not a control", () => {
    render(
      <HeaderIconBadge>
        <Text>glyph</Text>
      </HeaderIconBadge>,
    );
    const badge = screen.getByText("glyph").parentElement as HTMLElement;
    expect(badge.getAttribute("role")).toBeNull();
    expect(badge.getAttribute("tabindex")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
