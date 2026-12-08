import { expect, type Locator, type Page } from "@playwright/test";

/**
 * The sidebar footer differs by layout. Compact (phone) shows icon buttons for Import session,
 * Help and Settings. Desktop folds them into the account menu: signed out, its "more" button
 * opens it; signed in, the account row itself does. These helpers pick the path by whichever
 * control is on screen, so a spec states its intent and not the layout.
 */

const visible = (page: Page, testId: string): Locator =>
  page.locator(`[data-testid="${testId}"]:visible`).first();

type FooterKind = "compact" | "desktop-signed-out" | "desktop-signed-in";

async function footerKind(page: Page, timeout?: number): Promise<FooterKind> {
  const compactSettings = visible(page, "sidebar-settings");
  const more = visible(page, "sidebar-account-more");
  const account = visible(page, "sidebar-account");
  await compactSettings.or(more).or(account).first().waitFor({ state: "visible", timeout });
  if (await compactSettings.isVisible()) return "compact";
  if (await more.isVisible()) return "desktop-signed-out";
  return "desktop-signed-in";
}

/** Opens the sidebar's account menu (desktop) or help menu (compact) and returns the open menu. */
export async function openSidebarMenu(page: Page): Promise<Locator> {
  const kind = await footerKind(page);
  if (kind === "compact") {
    await visible(page, "sidebar-help").click();
    const menu = page.getByTestId("sidebar-help-menu");
    await expect(menu).toBeVisible();
    return menu;
  }
  await visible(
    page,
    kind === "desktop-signed-out" ? "sidebar-account-more" : "sidebar-account",
  ).click();
  const menu = page.getByTestId("sidebar-account-menu");
  await expect(menu).toBeVisible();
  return menu;
}

/** Opens a help entry (shortcuts, changelog, diagnostics, github) from the sidebar's menu. */
export async function clickSidebarHelpItem(page: Page, testId: string): Promise<void> {
  const menu = await openSidebarMenu(page);
  await menu.getByTestId(testId).click();
}

/** Clicks the sidebar's Settings control, wherever this layout keeps it. */
export async function clickSidebarSettings(page: Page): Promise<void> {
  if ((await footerKind(page)) === "compact") {
    await visible(page, "sidebar-settings").click();
    return;
  }
  const menu = await openSidebarMenu(page);
  await menu.getByTestId("sidebar-account-settings").click();
}

/** Clicks the sidebar's Import session control, wherever this layout keeps it. */
export async function clickSidebarImportSession(page: Page): Promise<void> {
  if ((await footerKind(page)) === "compact") {
    await visible(page, "sidebar-import-session").click();
    return;
  }
  const menu = await openSidebarMenu(page);
  await menu.getByTestId("sidebar-account-import-session").click();
}

/** Resolves once the sidebar footer offers a way to reach Settings, in either layout. */
export async function expectSidebarFooterVisible(
  page: Page,
  options: { timeout?: number } = {},
): Promise<void> {
  await footerKind(page, options.timeout);
}
