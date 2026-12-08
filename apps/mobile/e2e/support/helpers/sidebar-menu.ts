import { expect, type Locator, type Page } from "@playwright/test";

/**
 * The sidebar footer differs by account state. Signed out (desktop or compact) it shows icon
 * buttons for Import session, Help and Settings. Signed in, the account row replaces them and
 * its menu holds them. These helpers pick the path by whichever control is on screen, so a spec
 * states its intent and not the layout.
 */

const visible = (page: Page, testId: string): Locator =>
  page.locator(`[data-testid="${testId}"]:visible`).first();

type FooterKind = "icons" | "account";

async function footerKind(page: Page, timeout?: number): Promise<FooterKind> {
  const settings = visible(page, "sidebar-settings");
  const account = visible(page, "sidebar-account");
  await settings.or(account).first().waitFor({ state: "visible", timeout });
  return (await settings.isVisible()) ? "icons" : "account";
}

/** Opens the sidebar's help menu (icon row) or account menu (signed in) and returns the open menu. */
export async function openSidebarMenu(page: Page): Promise<Locator> {
  const kind = await footerKind(page);
  if (kind === "icons") {
    await visible(page, "sidebar-help").click();
    const menu = page.getByTestId("sidebar-help-menu");
    await expect(menu).toBeVisible();
    return menu;
  }
  await visible(page, "sidebar-account").click();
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
  if ((await footerKind(page)) === "icons") {
    await visible(page, "sidebar-settings").click();
    return;
  }
  const menu = await openSidebarMenu(page);
  await menu.getByTestId("sidebar-account-settings").click();
}

/** Clicks the sidebar's Import session control, wherever this layout keeps it. */
export async function clickSidebarImportSession(page: Page): Promise<void> {
  if ((await footerKind(page)) === "icons") {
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
