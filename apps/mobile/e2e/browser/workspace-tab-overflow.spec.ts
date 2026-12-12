import { expect, test } from "../support/fixtures";
import { gotoWorkspace } from "../support/helpers/launcher";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

test("shrinks workspace tabs before scrolling them with arrows and the mouse wheel", async ({
  page,
}) => {
  const files = Array.from({ length: 8 }, (_, index) => ({
    path: `long-workspace-tab-title-${index}.txt`,
    content: String(index),
  }));
  const workspace = await seedWorkspace({ repoPrefix: "tab-overflow-", repo: { files } });
  try {
    await page.setViewportSize({ width: 2400, height: 900 });
    const tabs = files.map(({ path }, index) => ({
      tabId: `file_${path}`,
      target: { kind: "file", path },
      createdAt: index,
    }));
    const pane = {
      id: "main",
      tabs,
      tabIds: tabs.map((tab) => tab.tabId),
      focusedTabId: tabs[0].tabId,
    };
    const layout = { root: { kind: "pane", pane }, focusedPaneId: pane.id };
    const state = { layoutByWorkspace: { [`${getServerId()}:${workspace.workspaceId}`]: layout } };
    await page.addInitScript((state) => {
      localStorage.setItem("workspace-layout-state", JSON.stringify({ state, version: 2 }));
    }, state);
    await gotoWorkspace(page, workspace.workspaceId);

    const first = page.getByTestId(`workspace-tab-${tabs[0].tabId}`);
    const row = page.getByTestId("workspace-tabs-row").filter({ has: first });
    const track = row.getByTestId("workspace-tabs-scroll");
    const left = row.getByTestId("workspace-tabs-scroll-left");
    const right = row.getByTestId("workspace-tabs-scroll-right");
    const chipWidth = () => first.evaluate((chip) => chip.getBoundingClientRect().width);
    await expect.poll(chipWidth).toBe(160);
    const otherPanelsWidth = 2400 - (await row.evaluate((node) => node.clientWidth));
    await page.setViewportSize({ width: otherPanelsWidth + 1150, height: 900 });
    await expect.poll(chipWidth).toBeLessThan(160);
    expect(await chipWidth()).toBeGreaterThan(96);
    expect(await track.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);

    await expect(left).toHaveCount(0);
    await expect(right).toHaveCount(0);

    await page.setViewportSize({ width: otherPanelsWidth + 650, height: 900 });
    await expect.poll(chipWidth).toBe(96);
    await expect
      .poll(() => track.evaluate((node) => node.scrollWidth - node.clientWidth))
      .toBeGreaterThan(0);
    const addButton = row.getByTestId("workspace-new-tab-button");
    const addPosition = await addButton.boundingBox();
    await expect(left).toBeDisabled();
    await expect(right).toBeEnabled();
    await right.click();
    await expect.poll(() => track.evaluate((node) => node.scrollLeft)).toBe(100);
    await expect(left).toBeEnabled();
    await expect(right).toBeEnabled();
    await left.focus();
    await page.keyboard.press("Enter");
    await expect(left).toBeDisabled();
    await expect(first).toHaveAttribute("aria-selected", "true");

    await track.hover();
    await page.mouse.wheel(0, 1600);
    await expect(right).toBeDisabled();
    await expect(left).toBeEnabled();
    await expect.poll(() => track.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
    expect(await addButton.boundingBox()).toEqual(addPosition);
    await page.mouse.wheel(0, -1600);
    await expect.poll(() => track.evaluate((node) => node.scrollLeft)).toBe(0);

    await page.emulateMedia({ reducedMotion: "reduce" });
    const offset = await track.evaluate((node) => {
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: 80, cancelable: true }));
      return node.scrollLeft;
    });
    expect(offset).toBe(80);

    await page.setViewportSize({ width: otherPanelsWidth + 1150, height: 900 });
    await expect(left).toHaveCount(0);
    await expect(right).toHaveCount(0);
  } finally {
    await workspace.cleanup();
  }
});
