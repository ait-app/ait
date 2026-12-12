import type { CDPSession, Locator } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoWorkspace } from "../support/helpers/launcher";
import { seedWorkspace } from "../support/helpers/seed-client";

test.use({ hasTouch: true, viewport: { width: 852, height: 882 } });

async function swipeLeft(session: CDPSession, scroll: Locator) {
  const box = (await scroll.boundingBox())!;
  const point = (fraction: number) => ({
    x: box.x + box.width * fraction,
    y: box.y + box.height / 2,
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [point(0.95)],
  });
  for (const fraction of [0.8, 0.5, 0.2, 0.05]) {
    await session.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [point(fraction)],
    });
  }
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test("the unfolded bottom rows clear system navigation and crowded status items stay reachable", async ({
  page,
}) => {
  const workspace = await seedWorkspace({ repoPrefix: "foldable-", title: "Status bar" });
  try {
    const session = await page.context().newCDPSession(page);
    const setInset = (bottom: number) =>
      session.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom } });
    await setInset(24);
    await page.addInitScript(() => {
      const settings = JSON.parse(localStorage.getItem("@paseo:app-settings") ?? "{}");
      localStorage.setItem(
        "@paseo:app-settings",
        JSON.stringify({
          ...settings,
          theme: "dark",
          language: "zh-CN",
          statusBarItems: {
            ...settings.statusBarItems,
            network: true,
            appVersion: true,
            usage: false,
          },
        }),
      );
    });
    await gotoWorkspace(page, workspace.workspaceId);
    const bar = page.getByTestId("status-bar");
    const footer = page.getByTestId("sidebar-footer");
    const host = bar.getByTestId("status-bar-host");
    const addProject = footer.getByTestId("sidebar-add-project");
    await expect(bar.getByTestId("status-bar-cpu")).toContainText(/\d%/);
    await expect(bar.getByTestId("status-bar-branch")).toBeVisible();
    for (const [inset, padding] of [
      [24, 16],
      [0, 0],
      [34, 26],
    ]) {
      await setInset(inset);
      await expect(bar).toHaveCSS("padding-bottom", `${padding}px`);
      await expect(footer).toHaveCSS("padding-bottom", `${padding}px`);
      expect((await bar.boundingBox())!.y).toBe((await footer.boundingBox())!.y);
      for (const item of [host, addProject]) {
        const box = (await item.boundingBox())!;
        expect(box.height).toBe(36);
        expect(box.y + box.height).toBe(882 - padding);
      }
    }

    // Keep the readings wider than the column even if network traffic drops to zero.
    await page.setViewportSize({ width: 720, height: 882 });
    const scroll = bar.getByTestId("status-bar-scroll");
    await expect
      .poll(() => scroll.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeGreaterThan(0);
    const branch = (await bar.getByTestId("status-bar-branch").boundingBox())!;
    const tasks = (await bar.getByTestId("status-bar-tasks-idle").boundingBox())!;
    expect(branch.x + branch.width).toBeLessThanOrEqual(tasks.x);
    await swipeLeft(session, scroll);
    await expect(bar.getByTestId("status-bar-app-version")).toBeInViewport({ ratio: 0.99 });

    await page.setViewportSize({ width: 390, height: 882 });
    await expect(bar).toHaveCount(0);
    await page.setViewportSize({ width: 852, height: 882 });
    await expect(bar).toHaveCSS("padding-bottom", "26px");
    await expect(host).toBeInViewport({ ratio: 1 });

    await page.setViewportSize({ width: 1280, height: 720 });
    await expect.poll(() => scroll.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect(bar.getByTestId("status-bar-app-version")).toBeInViewport({ ratio: 1 });
  } finally {
    await workspace.cleanup();
  }
});
