import { expect, test } from "../support/fixtures";
import { gotoWorkspace } from "../support/helpers/launcher";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { addScheduleHostAndReload as addHostAndReload } from "../support/helpers/schedule-host";
import { seedWorkspace } from "../support/helpers/seed-client";

test("host monitor reads real daemon counters and opens above the status bar", async ({
  page,
}, testInfo) => {
  const workspace = await seedWorkspace({ repoPrefix: "host-monitor-", title: "Host monitor" });
  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.addInitScript(() => {
      const settings = JSON.parse(localStorage.getItem("@paseo:app-settings") ?? "{}");
      localStorage.setItem(
        "@paseo:app-settings",
        JSON.stringify({ ...settings, language: "zh-CN" }),
      );
    });
    await gotoWorkspace(page, workspace.workspaceId);
    const trigger = page.getByTestId("status-bar-host");
    const cpu = page.getByTestId("status-bar-cpu");
    await expect(trigger).toBeVisible();
    await expect(cpu).toContainText(/\d%/);
    await trigger.click();
    const details = page.getByTestId("host-monitor-details").filter({ visible: true });
    await expect(details).toBeVisible();
    await expect(details).toContainText("linux");
    await expect(details).toContainText(/GiB|MiB/);
    await expect(details).toContainText(/Last sample|最后采样/);
    const triggerBounds = await trigger.boundingBox();
    const detailBounds = await details.boundingBox();
    expect(detailBounds!.y + detailBounds!.height).toBeLessThanOrEqual(triggerBounds!.y);
    await expect(
      details.getByTestId("host-monitor-history").first().locator("svg path"),
    ).toHaveAttribute("d", /L/);
    await expect(details.getByText(/最近 (1[0-9]|[2-9][0-9]) 秒/)).toBeVisible({ timeout: 20_000 });
    await expect(
      details.getByTestId("host-monitor-network-history").locator("svg path"),
    ).toHaveCount(2);
    const overflowingScrollContainers = () =>
      details.evaluate(
        (root) =>
          [root, ...root.querySelectorAll<HTMLElement>("*")].filter(
            (element) =>
              ["auto", "scroll"].includes(getComputedStyle(element).overflowY) &&
              element.scrollHeight > element.clientHeight + 1,
          ).length,
      );
    await expect.poll(overflowingScrollContainers).toBe(0);
    await page.screenshot({
      path: testInfo.outputPath("host-monitor-desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1280, height: 600 });
    await expect.poll(overflowingScrollContainers).toBe(0);
    await expect(details.getByTestId("host-monitor-footer")).toBeInViewport();
    await expect
      .poll(async () => {
        const bounds = await details.boundingBox();
        return bounds ? bounds.y + bounds.height : Infinity;
      })
      .toBeLessThanOrEqual(600);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.keyboard.press("Escape");
    await expect(details).not.toBeVisible();
    await expect(trigger).toBeVisible();
    await page.evaluate(() => {
      const settings = JSON.parse(localStorage.getItem("@paseo:app-settings") ?? "{}");
      localStorage.setItem("@paseo:app-settings", JSON.stringify({ ...settings, theme: "dark" }));
    });
    await page.reload();
    await expect(cpu).toContainText(/\d%/);
    await trigger.click();
    await expect(details).toBeVisible();
    await expect(details.getByText("实时", { exact: true })).toBeVisible();
    await expect(
      details.getByTestId("host-monitor-history").first().locator("svg path"),
    ).toHaveAttribute("d", /L/);
    await expect(details).toHaveCSS("opacity", "1");
    await page.screenshot({
      animations: "disabled",
      path: testInfo.outputPath("host-monitor-desktop-dark.png"),
      fullPage: true,
    });
  } finally {
    await workspace.cleanup();
  }
});

test("host selection stays pinned while offline and can resume following the workspace", async ({
  page,
}) => {
  const workspace = await seedWorkspace({ repoPrefix: "host-monitor-multiple-" });
  const secondary = await startIsolatedHostDaemon("monitor-secondary");
  try {
    await gotoWorkspace(page, workspace.workspaceId);
    await addHostAndReload({
      page,
      serverId: secondary.serverId,
      port: secondary.port,
      label: "Monitor secondary",
    });
    const trigger = page.getByTestId("status-bar-host");
    const cpu = page.getByTestId("status-bar-cpu");
    // Wait for the workspace's connected status bar after the registry reload.
    await expect(cpu).toContainText(/\d%/);
    await trigger.click();
    const detail = page.getByTestId("host-monitor-details").filter({ visible: true });
    await expect(detail).toBeVisible();
    await detail.getByRole("button", { name: "Monitor host", exact: true }).click();
    await page
      .getByTestId("combobox-desktop-container")
      .getByText("Monitor secondary", { exact: true })
      .click();
    await expect(trigger).toContainText("Monitor secondary");
    const hostSelect = detail.getByRole("button", { name: "Monitor host", exact: true });
    await expect(hostSelect).toContainText("Monitor secondary");
    await expect(detail).toContainText("linux");
    await secondary.close();
    await expect(detail.getByTestId("host-monitor-state")).toContainText("Host offline");
    await expect(trigger).toContainText("Monitor secondary");
    await expect(cpu).toHaveText("—");
    await expect(detail).toContainText("Last sample");
    const lastSample = await detail.getByTestId("host-monitor-footer").textContent();
    await page.keyboard.press("Escape");
    await expect(detail).not.toBeVisible();
    await trigger.click();
    await expect(detail.getByTestId("host-monitor-footer")).toHaveText(lastSample!);
    await hostSelect.click();
    await page
      .getByTestId("combobox-desktop-container")
      .getByText("Follow current workspace", { exact: true })
      .click();
    await expect(hostSelect).toContainText("Follow current workspace");
    await expect(trigger).not.toContainText("Monitor secondary");
    await expect(cpu).toContainText(/\d%/);
  } finally {
    await secondary.close();
    await workspace.cleanup();
  }
});
