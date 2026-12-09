import { expect, test } from "../support/fixtures";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { buildWorkspaceTabPersistenceKey } from "../../src/workspace-tabs/model";

const titles = [
  "工作区启动流程",
  "检查登录回调",
  "搜索输入框焦点",
  "修复编辑器换行",
  "整理发布说明",
  "验证终端配色",
  "补充导航测试",
  "检查缓存目录",
  "同步快捷键设置",
  "对齐工具栏按钮",
  "优化长列表滚动",
  "恢复分屏布局",
  "跟进文件预览",
  "更新会话标题",
  "检查任务总览的变更",
  "评审任务看板工具栏",
];

test("switches tabs from the fixed count button in an overflowing pane", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  const workspace = await seedWorkspace({ repoPrefix: "tab-switcher-", title: "桌面工作区" });
  try {
    const agents = await Promise.all(
      titles.map((title) =>
        workspace.client.createAgent({
          provider: "codex",
          model: "offline-model",
          title,
          cwd: workspace.repoPath,
          workspaceId: workspace.workspaceId,
        }),
      ),
    );
    const currentAgent = agents.at(-1)!;
    await workspace.client.sendAgentMessage(currentAgent.id, "评审桌面工作区的任务看板工具栏。");
    await workspace.client.waitForFinish(currentAgent.id);
    const tabs = agents.map((agent, index) => ({
      tabId: `agent_${agent.id}`,
      target: { kind: "agent", agentId: agent.id },
      createdAt: index + 1,
    }));
    const pane = {
      id: "main-pane",
      tabs,
      tabIds: tabs.map((t) => t.tabId),
      focusedTabId: tabs.at(-1)!.tabId,
    };
    const key = buildWorkspaceTabPersistenceKey({
      serverId: getServerId(),
      workspaceId: workspace.workspaceId,
    })!;
    await page.addInitScript(
      ({ key, pane }) => {
        localStorage.setItem(
          "@paseo:app-settings",
          JSON.stringify({ theme: "light", language: "zh-CN" }),
        );
        localStorage.setItem(
          "workspace-layout-state",
          JSON.stringify({
            version: 2,
            state: {
              layoutByWorkspace: {
                [key]: { root: { kind: "pane", pane }, focusedPaneId: pane.id },
              },
            },
          }),
        );
      },
      { key, pane },
    );
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: agents.at(-1)!.id });
    const chip = (index: number) => page.getByTestId(`workspace-tab-${tabs[index].tabId}`);
    const trigger = page
      .getByTestId("workspace-tabs-row")
      .filter({ has: chip(0) })
      .getByTestId("workspace-desktop-tab-switcher");
    await expect(trigger).toHaveText(String(titles.length));
    await expect(chip(titles.length - 1)).toHaveAttribute("aria-selected", "true");
    await page.screenshot({ path: testInfo.outputPath("tabs-closed.png") });
    await trigger.click();
    const dialog = page.getByRole("dialog");
    const search = dialog.getByPlaceholder("搜索标签");
    await expect(search).toBeFocused();
    const rows = dialog.getByRole("button");
    await expect(rows).toHaveText(titles.map((title) => new RegExp(title)));
    await expect(rows.last()).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("tabs-open.png") });
    await search.fill("搜索输入框焦点");
    await expect(rows).toHaveCount(1);
    await search.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(chip(2)).toHaveAttribute("aria-selected", "true");
    await trigger.click();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
    await search.press("ArrowDown");
    await search.press("Enter");
    await expect(chip(3)).toHaveAttribute("aria-selected", "true");
    await trigger.click();
    await expect(search).toBeFocused();
    await search.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(chip(3)).toHaveAttribute("aria-selected", "true");
  } finally {
    await workspace.cleanup();
  }
});
