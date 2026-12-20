// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountInfo } from "@ait/client/internal/account-session";
import { i18n } from "@/i18n/i18next";
import { SidebarAccountMenu, useIsAccountSignedIn } from "./sidebar-account-menu";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-11-22T00:00:00Z");

interface Account {
  status: "logged_out" | "connecting" | "online" | "error";
  center: string;
  name: string;
  accountId?: string;
  accountExpiresAt?: string | null;
}

const mocks = vi.hoisted(() => ({
  load: vi.fn<() => Promise<AccountInfo>>(),
  command: vi.fn<(command: string) => Promise<unknown>>(),
  toastError: vi.fn<(message: string) => void>(),
  account: {} as Account,
  visible: true,
  usageReads: 0,
  menuOpen: true,
}));

vi.mock("@/runtime/account-state", () => ({
  useAccountState: <T,>(selector: (state: Account) => T) => selector(mocks.account),
  loadAccountInfo: mocks.load,
  accountCommand: mocks.command,
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: mocks.toastError }) }));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => mocks.visible }));
vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => null }));
vi.mock("./sidebar-help-menu", () => ({
  SidebarHelpMenuItems: ({ onOpenVersions }: { onOpenVersions?: () => void }) => (
    <div data-testid="sidebar-help-items">
      {onOpenVersions ? <a data-testid="sidebar-help-versions" onClick={onOpenVersions} /> : null}
    </div>
  ),
}));
// The menu must not read usage or host status: desktop shows both in the status bar.
vi.mock("@/usage/sidebar-item", () => ({
  useUsageSummary: () => {
    mocks.usageReads += 1;
    return [];
  },
  UsageSidebarItem: () => {
    mocks.usageReads += 1;
    return <div data-testid="sidebar-usage" />;
  },
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  // Like the real menu, content mounts only while the menu is open.
  DropdownMenuContent: ({ children }: { children: ReactNode }) =>
    mocks.menuOpen ? <div>{children}</div> : null,
  DropdownMenuTrigger: ({
    children,
    testID,
    accessibilityLabel,
  }: {
    children: ReactNode;
    testID: string;
    accessibilityLabel: string;
  }) => (
    <button data-testid={testID} aria-label={accessibilityLabel}>
      {children}
    </button>
  ),
  DropdownMenuItem: ({
    children,
    testID,
    onSelect,
  }: {
    children: ReactNode;
    testID: string;
    onSelect: () => void;
  }) => (
    <button data-testid={testID} onClick={onSelect}>
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuHint: ({
    children,
    trailing,
    testID,
  }: {
    children: ReactNode;
    trailing: ReactNode;
    testID: string;
  }) => (
    <div data-testid={testID}>
      {children} {trailing}
    </div>
  ),
  useDropdownMenuClose: () => () => {},
}));

function isoIn(ms: number): string {
  return new Date(NOW + ms).toISOString();
}

function renderMenu(handlers?: {
  onOpenSettings?: () => void;
  onImportSession?: () => void;
  onOpenVersions?: () => void;
  rowHeight?: number;
}) {
  return render(
    <SidebarAccountMenu
      onOpenSettings={handlers?.onOpenSettings ?? vi.fn()}
      onImportSession={handlers?.onImportSession ?? vi.fn()}
      onOpenVersions={handlers?.onOpenVersions}
      rowHeight={handlers?.rowHeight}
    />,
  );
}

beforeEach(async () => {
  vi.useFakeTimers({
    now: NOW,
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  mocks.load.mockReset();
  mocks.load.mockRejectedValue(new Error("offline"));
  mocks.command.mockReset();
  mocks.command.mockResolvedValue(undefined);
  mocks.toastError.mockReset();
  mocks.visible = true;
  mocks.usageReads = 0;
  mocks.menuOpen = true;
  mocks.account = {
    status: "online",
    center: "https://example.test/api",
    name: "Neco",
    accountId: "account-1",
    accountExpiresAt: isoIn(3 * DAY),
  };
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("SidebarAccountMenu", () => {
  it("shows who is signed in and a Pro badge while the account has Pro", () => {
    const view = renderMenu();

    expect(view.getByTestId("sidebar-account-name").textContent).toBe("Neco");
    expect(view.getByTestId("sidebar-account-pro").textContent).toBe("Pro");
    expect(view.getByTestId("sidebar-account").getAttribute("aria-label")).toBe("Neco, Pro");
  });

  it("puts the badge after the name on one line, the name giving way first", () => {
    for (const rowHeight of [undefined, 28]) {
      const view = renderMenu({ rowHeight });
      const name = view.getByTestId("sidebar-account-name");
      const badge = view.getByTestId("sidebar-account-pro");
      const text = name.parentElement as HTMLElement;

      expect(getComputedStyle(text).flexDirection).toBe("row");
      expect(badge.parentElement).toBe(text);
      expect(text.textContent).toBe("NecoPro");
      expect(getComputedStyle(name).flexShrink).toBe("1");
      expect(getComputedStyle(badge).flexShrink).toBe("0");
      view.unmount();
    }
  });

  it("shows Pro with no end date the same as Pro that ends", () => {
    mocks.account.accountExpiresAt = null;
    const view = renderMenu();

    expect(view.getByTestId("sidebar-account-pro").textContent).toBe("Pro");
  });

  it.each([
    ["after Pro has ended", isoIn(-HOUR)],
    ["while it is unknown whether the account has Pro", undefined],
  ])("shows only the name %s", (_name, expiresAt) => {
    mocks.account.accountExpiresAt = expiresAt;
    const view = renderMenu({ rowHeight: 28 });

    expect(view.getByTestId("sidebar-account-name").parentElement?.textContent).toBe("Neco");
    expect(view.queryByTestId("sidebar-account-pro")).toBeNull();
    expect(view.getByTestId("sidebar-account").getAttribute("aria-label")).toBe("Neco");
  });

  it("asks the service for the account now and every 10 minutes while visible and online", () => {
    renderMenu();
    expect(mocks.load).toHaveBeenCalledOnce();

    act(() => {
      vi.advanceTimersByTime(10 * 60 * 1000);
    });
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });

  // The service's answer reaches the badge through the account snapshot it updates.
  it("drops the badge when the snapshot learns that Pro has ended", () => {
    mocks.account.accountExpiresAt = null;
    const view = renderMenu();
    expect(view.getByTestId("sidebar-account-pro").textContent).toBe("Pro");

    mocks.account.accountExpiresAt = isoIn(-DAY);
    view.rerender(<SidebarAccountMenu onOpenSettings={vi.fn()} onImportSession={vi.fn()} />);

    expect(view.queryByTestId("sidebar-account-pro")).toBeNull();
    expect(view.getByTestId("sidebar-account").getAttribute("aria-label")).toBe("Neco");
  });

  it("shows the badge when the snapshot learns that Pro was activated", () => {
    mocks.account.accountExpiresAt = isoIn(-DAY);
    const view = renderMenu();
    expect(view.queryByTestId("sidebar-account-pro")).toBeNull();

    mocks.account.accountExpiresAt = isoIn(95 * DAY);
    view.rerender(<SidebarAccountMenu onOpenSettings={vi.fn()} onImportSession={vi.fn()} />);

    expect(view.getByTestId("sidebar-account-pro").textContent).toBe("Pro");
  });

  it("does not ask the service while signed in but not connected", () => {
    mocks.account.status = "connecting";
    renderMenu();

    expect(mocks.load).not.toHaveBeenCalled();
  });

  it("drops the badge when Pro ends", () => {
    mocks.account.accountExpiresAt = isoIn(2 * DAY);
    const view = renderMenu();
    expect(view.getByTestId("sidebar-account-pro").textContent).toBe("Pro");

    act(() => {
      vi.advanceTimersByTime(2 * DAY - 1);
    });
    expect(view.getByTestId("sidebar-account-pro").textContent).toBe("Pro");

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(view.queryByTestId("sidebar-account-pro")).toBeNull();
  });

  it("keeps Settings, Import session and Help reachable from its menu", () => {
    const onOpenSettings = vi.fn();
    const onImportSession = vi.fn();
    const view = renderMenu({ onOpenSettings, onImportSession });

    fireEvent.click(view.getByTestId("sidebar-account-settings"));
    fireEvent.click(view.getByTestId("sidebar-account-import-session"));

    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(onImportSession).toHaveBeenCalledOnce();
    expect(view.getByTestId("sidebar-help-items")).toBeTruthy();
  });

  it("ends with Sign out, which signs the account out", async () => {
    const view = renderMenu();

    const items = view.getAllByRole("button").map((item) => item.getAttribute("data-testid"));
    expect(items.at(-1)).toBe("sidebar-account-sign-out");

    fireEvent.click(view.getByTestId("sidebar-account-sign-out"));
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.command).toHaveBeenCalledExactlyOnceWith("account_logout");
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("reports a failed sign-out", async () => {
    mocks.command.mockRejectedValue(new Error("The service is unreachable."));
    const view = renderMenu();

    fireEvent.click(view.getByTestId("sidebar-account-sign-out"));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith("The service is unreachable.");
  });

  it("ignores a second Sign out while the first is still running", () => {
    mocks.command.mockReturnValue(new Promise(() => {}));
    const view = renderMenu();

    fireEvent.click(view.getByTestId("sidebar-account-sign-out"));
    fireEvent.click(view.getByTestId("sidebar-account-sign-out"));

    expect(mocks.command).toHaveBeenCalledOnce();
  });
});

describe("SidebarAccountMenu without a status block", () => {
  it("never names the host", () => {
    const view = renderMenu();

    expect(view.queryByTestId("sidebar-account-status")).toBeNull();
    expect(view.getByTestId("sidebar-account").getAttribute("aria-label")).toBe("Neco, Pro");
  });

  it("opens straight onto Settings, with no usage or host monitor in the menu", () => {
    const view = renderMenu();

    expect(view.queryByTestId("sidebar-account-menu-status")).toBeNull();
    expect(view.queryByTestId("sidebar-usage")).toBeNull();
    expect(view.queryByTestId("sidebar-host-monitor")).toBeNull();
    expect(mocks.usageReads).toBe(0);
  });

  it("hands the versions entry its destination", () => {
    const onOpenVersions = vi.fn();
    const view = renderMenu({ onOpenVersions });

    fireEvent.click(view.getByTestId("sidebar-help-versions"));
    expect(onOpenVersions).toHaveBeenCalledOnce();
  });
});

describe("SidebarAccountMenu actions", () => {
  it("keeps Settings and Import session working in the menu", () => {
    const onOpenSettings = vi.fn();
    const onImportSession = vi.fn();
    const view = renderMenu({ onOpenSettings, onImportSession });

    fireEvent.click(view.getByTestId("sidebar-account-settings"));
    fireEvent.click(view.getByTestId("sidebar-account-import-session"));
    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(onImportSession).toHaveBeenCalledOnce();
  });
});

describe("useIsAccountSignedIn", () => {
  function Probe() {
    return <span data-testid="signed-in">{String(useIsAccountSignedIn())}</span>;
  }

  it.each([
    ["logged_out", "false"],
    ["connecting", "true"],
    ["online", "true"],
    ["error", "true"],
  ] as const)("treats %s as signed in: %s", (status, expected) => {
    mocks.account.status = status;
    const view = render(<Probe />);

    expect(view.getByTestId("signed-in").textContent).toBe(expected);
  });
});
