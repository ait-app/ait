// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppDiagnosticStore } from "@/diagnostics/store";
import { i18n } from "@/i18n/i18next";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarHelpMenu, SidebarHelpMenuItems } from "./sidebar-help-menu";

const app = vi.hoisted(() => ({
  hosts: [] as { serverId: string; label: string }[],
  connected: new Set<string>(),
  daemonVersions: {} as Record<string, string>,
  shortcutsAvailable: true,
  openChangelog: vi.fn(),
  openExternalUrl: vi.fn(async () => {}),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getHosts: () => app.hosts }),
  useHostRuntimeIsConnected: (serverId: string) => app.connected.has(serverId),
}));
vi.mock("@/hosts/host-groups", () => ({ groupHosts: <T,>(hosts: T[]) => hosts }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: <T,>(
    selector: (state: { sessions: Record<string, { serverInfo: { version: string } }> }) => T,
  ) =>
    selector({
      sessions: Object.fromEntries(
        Object.entries(app.daemonVersions).map(([serverId, version]) => [
          serverId,
          { serverInfo: { version } },
        ]),
      ),
    }),
}));
vi.mock("@/keyboard/availability", () => ({
  useKeyboardShortcutsAvailable: () => app.shortcutsAvailable,
}));
vi.mock("@/utils/app-version", () => ({ resolveAppVersion: () => "1.4.0" }));
vi.mock("@/changelog", () => ({ openChangelog: app.openChangelog }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: app.openExternalUrl }));

beforeEach(async () => {
  await i18n.changeLanguage("en");
  app.hosts = [];
  app.connected = new Set();
  app.daemonVersions = {};
  app.shortcutsAvailable = true;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useKeyboardShortcutsStore.getState().setShortcutsDialogOpen(false);
  useAppDiagnosticStore.getState().close();
});

async function openMenu(onSignIn?: () => void) {
  render(<SidebarHelpMenu onSignIn={onSignIn} />);
  fireEvent.click(screen.getByTestId("sidebar-help"));
  return screen.findByTestId("sidebar-help-menu");
}

describe("sidebar help menu", () => {
  it("stays closed until its trigger is pressed", async () => {
    render(<SidebarHelpMenu />);
    expect(screen.getByLabelText("Help and support")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-help-menu")).toBeNull();
    fireEvent.click(screen.getByTestId("sidebar-help"));
    expect(await screen.findByTestId("sidebar-help-menu")).toBeTruthy();
  });

  it("offers sign in first, then a separator, when given a sign-in action", async () => {
    const onSignIn = vi.fn();
    const menu = await openMenu(onSignIn);
    const items = menu.querySelectorAll("[data-testid^='sidebar-help-']");
    expect(items[0]?.getAttribute("data-testid")).toBe("sidebar-help-sign-in");
    expect(screen.getByText("Sign in")).toBeTruthy();
    fireEvent.click(screen.getByTestId("sidebar-help-sign-in"));
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });

  it("has no sign-in item without a sign-in action", async () => {
    await openMenu();
    expect(screen.queryByTestId("sidebar-help-sign-in")).toBeNull();
  });

  it("opens the keyboard shortcuts dialog", async () => {
    await openMenu();
    fireEvent.click(screen.getByTestId("sidebar-help-shortcuts"));
    expect(useKeyboardShortcutsStore.getState().shortcutsDialogOpen).toBe(true);
  });

  it("leaves the shortcuts entry out where there is no keyboard", async () => {
    app.shortcutsAvailable = false;
    await openMenu();
    expect(screen.queryByTestId("sidebar-help-shortcuts")).toBeNull();
    expect(screen.getByTestId("sidebar-help-changelog")).toBeTruthy();
  });

  it("opens the changelog", async () => {
    await openMenu();
    fireEvent.click(screen.getByTestId("sidebar-help-changelog"));
    expect(app.openChangelog).toHaveBeenCalledTimes(1);
  });

  it("opens the app diagnostics", async () => {
    await openMenu();
    expect(useAppDiagnosticStore.getState().visible).toBe(false);
    fireEvent.click(screen.getByTestId("sidebar-help-diagnostics"));
    expect(useAppDiagnosticStore.getState().visible).toBe(true);
  });

  it("opens a new GitHub issue in the browser", async () => {
    await openMenu();
    fireEvent.click(screen.getByTestId("sidebar-help-github"));
    expect(app.openExternalUrl).toHaveBeenCalledWith("https://github.com/ait-app/ait/issues/new");
  });

  it("lists the app version and each host's daemon version, or that it is offline", async () => {
    app.hosts = [
      { serverId: "laptop", label: "Laptop" },
      { serverId: "server", label: "Build server" },
    ];
    app.connected = new Set(["laptop"]);
    app.daemonVersions = { laptop: "1.3.2", server: "1.0.0" };
    await openMenu();

    expect(screen.getByTestId("sidebar-help-version").textContent).toBe("Aitv1.4.0");
    expect(screen.getByTestId("sidebar-help-host-version-laptop").textContent).toBe("Laptopv1.3.2");
    // A version remembered from an earlier connection is not shown as current.
    expect(screen.getByTestId("sidebar-help-host-version-server").textContent).toBe(
      "Build serverOffline",
    );
  });

  it("offers one entry that opens the versions page instead of the list, when given one", async () => {
    app.hosts = [{ serverId: "laptop", label: "Laptop" }];
    const onOpenVersions = vi.fn();
    render(
      <DropdownMenu open onOpenChange={() => {}}>
        <DropdownMenuTrigger testID="trigger">
          <span />
        </DropdownMenuTrigger>
        <DropdownMenuContent testID="menu">
          <SidebarHelpMenuItems onOpenVersions={onOpenVersions} />
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await screen.findByTestId("menu");

    expect(screen.queryByTestId("sidebar-help-version")).toBeNull();
    expect(screen.queryByTestId("sidebar-help-host-version-laptop")).toBeNull();
    fireEvent.click(screen.getByTestId("sidebar-help-versions"));
    expect(onOpenVersions).toHaveBeenCalledTimes(1);
  });
});
