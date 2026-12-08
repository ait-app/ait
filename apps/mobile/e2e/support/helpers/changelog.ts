import { expect, type Locator, type Page } from "@playwright/test";
import { clickSidebarHelpItem } from "./sidebar-menu";

const CHANGELOG_SOURCE_URL = "https://raw.githubusercontent.com/ait-app/ait/main/CHANGELOG.md";

/**
 * Serves a changelog to the app instead of the repository's.
 *
 * The sheet renders whatever the document contains, so a fixture is how a test
 * states which authoring shapes it cares about.
 */
export async function serveChangelog(page: Page, lines: string[]): Promise<void> {
  await page.route(CHANGELOG_SOURCE_URL, (route) =>
    route.fulfill({ status: 200, contentType: "text/plain", body: lines.join("\n") }),
  );
}

export async function openWhatsNew(page: Page): Promise<Locator> {
  await clickSidebarHelpItem(page, "sidebar-help-changelog");

  const sheet = page.getByTestId("changelog-sheet");
  await expect(sheet).toBeVisible();
  return sheet;
}

export function release(sheet: Locator, version: string): Locator {
  return sheet.getByTestId(`changelog-release-${version}`);
}
