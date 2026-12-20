import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { create } from "zustand";
import { expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { SidebarAccountMenu } from "./sidebar-account-menu";

const first = { serverId: "first", label: "Desktop" };
const second = { serverId: "second", label: "Laptop" };
const useHostsFixture = create(() => ({ hosts: [first, second], online: true }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => useHostsFixture((state) => state.hosts),
  getHostRuntimeStore: () => ({ getHosts: () => useHostsFixture.getState().hosts }),
  useHostRuntimeIsConnected: (id: string) =>
    useHostsFixture((state) => id !== second.serverId || state.online),
}));
vi.mock("@/stores/session-store", () => ({ useSessionStore: () => "0.2.25" }));
vi.mock("@/runtime/account-state", () => ({
  useAccountState: (select: (state: { name: string; status: string }) => unknown) =>
    select({ name: "oowl@example.com", status: "logged_in" }),
  accountCommand: vi.fn(),
}));
vi.mock("@/hooks/use-account-pro", () => ({ useAccountPro: () => "pro" }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({}) }));
vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => null }));
vi.mock("@/keyboard/availability", () => ({ useKeyboardShortcutsAvailable: () => true }));
vi.mock("@/utils/app-version", () => ({ resolveAppVersion: () => "0.2.25" }));
vi.mock("@/changelog", () => ({ openChangelog: () => {} }));

vi.mock("react-native-reanimated", async (original) => ({
  ...(await original<typeof import("react-native-reanimated")>()),
  Keyframe: class {
    duration() {
      return undefined;
    }
  },
}));

function element(id: string) {
  const node = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (!node) throw new Error(`Missing ${id}`);
  return node;
}

it("keeps the open account menu in place through disconnects and host list refreshes", async () => {
  await i18n.changeLanguage("en");
  const container = document.createElement("div");
  container.style.cssText = "position:fixed;bottom:0;left:0;width:280px";
  document.body.append(container);
  const root = createRoot(container);
  const menu = () => element("sidebar-account-menu");
  const laptop = () => element("sidebar-help-host-version-second");
  try {
    flushSync(() =>
      root.render(<SidebarAccountMenu onOpenSettings={vi.fn()} onImportSession={vi.fn()} />),
    );
    element("sidebar-account").click();
    await expect.poll(() => menu().getBoundingClientRect().top).toBeGreaterThan(0);
    const top = menu().getBoundingClientRect().top;
    const height = menu().getBoundingClientRect().height;
    for (const connected of [false, true, false]) {
      flushSync(() => useHostsFixture.setState({ online: connected }));
      expect(laptop().textContent).toContain(connected ? "v0.2.25" : "Offline");
      expect(menu().getBoundingClientRect().height).toBe(height);
      expect(menu().getBoundingClientRect().top).toBe(top);
    }
    flushSync(() => useHostsFixture.setState({ hosts: [first] }));
    expect(menu().getBoundingClientRect().height).toBe(height);
    expect(menu().getBoundingClientRect().top).toBe(top);
    expect(laptop().textContent).toContain("Offline");

    flushSync(() =>
      useHostsFixture.setState({ hosts: [first, { serverId: "new", label: "New host" }] }),
    );
    expect(menu().querySelector('[data-testid="sidebar-help-host-version-new"]')).toBeNull();
    element("sidebar-account-menu-backdrop").click();
    await expect
      .poll(() => document.querySelector('[data-testid="sidebar-account-menu"]'))
      .toBeNull();
    element("sidebar-account").click();
    await expect.poll(() => menu().getBoundingClientRect().top).toBeGreaterThan(0);
    expect(menu().querySelector('[data-testid="sidebar-help-host-version-second"]')).toBeNull();
    expect(element("sidebar-help-host-version-new").textContent).toContain("New host");
  } finally {
    flushSync(() => root.unmount());
    container.remove();
  }
});

it("keeps the account name readable and the Pro badge beside it in a narrow footer", async () => {
  await i18n.changeLanguage("en");
  const container = document.createElement("div");
  container.style.cssText = "position:fixed;bottom:0;left:0;width:200px;display:flex";
  document.body.append(container);
  const root = createRoot(container);
  try {
    flushSync(() =>
      root.render(<SidebarAccountMenu onOpenSettings={vi.fn()} onImportSession={vi.fn()} />),
    );
    const trigger = element("sidebar-account").getBoundingClientRect();
    const name = element("sidebar-account-name").getBoundingClientRect();
    const badge = element("sidebar-account-pro").getBoundingClientRect();
    expect(name.width).toBeGreaterThanOrEqual(40);
    expect(badge.left).toBeGreaterThan(name.right);
    for (const box of [name, badge]) {
      expect(box.left).toBeGreaterThanOrEqual(trigger.left);
      expect(box.right).toBeLessThanOrEqual(trigger.right);
      expect(box.top).toBeGreaterThanOrEqual(trigger.top);
      expect(box.bottom).toBeLessThanOrEqual(trigger.bottom);
    }
  } finally {
    flushSync(() => root.unmount());
    container.remove();
  }
});

it("fits the desktop footer's row: name then Pro badge on one line, the name giving way first", async () => {
  await i18n.changeLanguage("en");
  const container = document.createElement("div");
  container.style.cssText = "position:fixed;bottom:0;left:0;width:260px;display:flex";
  document.body.append(container);
  const root = createRoot(container);
  const measure = () => ({
    trigger: element("sidebar-account").getBoundingClientRect(),
    name: element("sidebar-account-name").getBoundingClientRect(),
    badge: element("sidebar-account-pro").getBoundingClientRect(),
  });
  try {
    flushSync(() =>
      root.render(
        <SidebarAccountMenu onOpenSettings={vi.fn()} onImportSession={vi.fn()} rowHeight={28} />,
      ),
    );
    const wide = measure();
    expect(wide.trigger.height).toBe(28);
    expect(element("sidebar-account-pro").textContent).toBe("Pro");
    // One line: the badge sits after the name, not beneath it, and the name does not wrap.
    expect(wide.badge.left).toBeGreaterThan(wide.name.right);
    expect(wide.badge.top).toBeLessThan(wide.name.bottom);
    expect(wide.name.height).toBeLessThanOrEqual(20);

    container.style.width = "180px";
    const narrow = measure();
    // The name ellipsizes while the badge keeps its full width.
    expect(narrow.name.width).toBeLessThan(wide.name.width);
    expect(narrow.badge.width).toBe(wide.badge.width);
    for (const { trigger, name, badge } of [wide, narrow]) {
      for (const box of [name, badge]) {
        expect(box.left).toBeGreaterThanOrEqual(trigger.left);
        expect(box.right).toBeLessThanOrEqual(trigger.right);
        expect(box.top).toBeGreaterThanOrEqual(trigger.top);
        expect(box.bottom).toBeLessThanOrEqual(trigger.bottom);
      }
    }
  } finally {
    flushSync(() => root.unmount());
    container.remove();
  }
});
