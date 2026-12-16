import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { expect, test } from "../support/fixtures";
import { repoRoot } from "../support/helpers/ait-daemon";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { buildHostAgentDetailRoute, buildSchedulesRoute } from "../../src/utils/host-routes";

const config = path.join(tmpdir(), "ait-quota-" + randomUUID());

test.use({
  locale: "zh-CN",
  e2eDaemonEnvironment: {
    AIT_SERVER_CLAUDE_BIN: path.join(
      repoRoot,
      "crates/provider/claude/tests/fixtures/claude_code.py",
    ),
    CLAUDE_CONFIG_DIR: config,
  },
});

test.afterAll(async () => {
  await rm(config, { recursive: true, force: true });
});

test("the quota card schedules one continuation in the original session with the page closed", async ({
  page,
}) => {
  const workspace = await seedWorkspace({ repoPrefix: "ait-quota-" });
  const client = await connectDaemonClient<DaemonClient>({ clientIdPrefix: "quota" });
  const { workspaceId } = workspace;
  try {
    const agent = await client.createAgent({
      provider: "claude",
      model: "sonnet",
      cwd: workspace.repoPath,
      workspaceId,
      title: "Quota recovery",
    });
    for (const prompt of ["start the task", "provider-error:plan"]) {
      await client.sendMessage(agent.id, prompt);
      await client.waitForFinish(agent.id, 15_000);
    }
    const failed = (await client.fetchAgent(agent.id))?.agent;
    const session = failed?.runtimeInfo?.sessionId;
    expect(session).toBeTruthy();
    expect(failed?.status).toBe("error");
    const url = buildHostAgentDetailRoute(getServerId(), agent.id, workspaceId);
    await page.goto(url);
    const card = page.getByTestId("quota-resume-card");
    const composer = page.getByTestId("message-input-root").filter({ visible: true }).first();
    await expect(card.getByText("5h")).toBeVisible({ timeout: 30_000 });
    await expect(card.getByRole("button", { name: "指定时间" })).toBeVisible();
    const confirm = card.getByRole("button", { name: /\d{2}:\d{2} 继续/ });
    await expect(confirm).toBeVisible();
    await expect(card.getByText(/重置 · .* 后/)).toBeVisible();
    await expect(composer).toBeVisible();
    const box = await card.boundingBox();
    const input = await composer.boundingBox();
    if (!box || !input) throw new Error("Missing quota card or message input");
    expect(box.x).toBeCloseTo(input.x, 0);
    expect(box.width).toBeCloseTo(input.width, 0);
    expect(input.y - (box.y + box.height)).toBeGreaterThanOrEqual(0);
    expect(input.y - (box.y + box.height)).toBeLessThan(24);
    await confirm.click();
    await expect(card.getByText(/\d{2}:\d{2} 自动继续/)).toBeVisible();
    await page.reload();
    await expect(card.getByRole("button", { name: "取消" })).toBeVisible();
    await expect(page.getByText("因额度上限暂停")).toBeVisible();
    const { schedules } = await client.scheduleList({ workspaceId });
    expect(schedules).toHaveLength(1);
    const [schedule] = schedules;
    expect(schedule).toMatchObject({
      target: { type: "agent", agentId: agent.id },
      cadence: { type: "once" },
      maxRuns: 1,
    });
    const failure = failed?.runtimeInfo?.extra?.quotaFailure;
    expect(failure).toMatchObject({ id: schedule.quotaFailureId, resetsAt: expect.any(String) });
    const { resetsAt } = failure as { resetsAt: string };
    expect(Date.parse(schedule.nextRunAt ?? "") - Date.parse(resetsAt)).toBe(120_000);
    await page.goto(buildSchedulesRoute());
    await expect(page.getByTestId("schedules-active-section").getByText("自动继续")).toBeVisible();

    // Bring the fixture's future reset forward and let the daemon deliver without a browser.
    await page.goto("about:blank");
    const { id } = schedule;
    const result = await client.scheduleUpdate({
      id,
      cadence: { type: "once", at: new Date(Date.now() + 2_000).toISOString() },
    });
    expect(result.error).toBeNull();
    await expect
      .poll(async () => (await client.scheduleList({ workspaceId })).schedules, {
        timeout: 20_000,
      })
      .toEqual([]);
    const { entries } = await client.fetchAgentTimeline(agent.id);
    const deliveries = entries.filter(
      ({ item }) =>
        item.type === "user_message" &&
        item.origin?.kind === "schedule" &&
        item.origin.scheduleId === id,
    );
    expect(deliveries).toHaveLength(1);
    expect(
      entries.some(
        ({ item }) => item.type === "assistant_message" && item.text.includes(schedule.prompt),
      ),
    ).toBe(true);
    const resumed = (await client.fetchAgent(agent.id))?.agent;
    expect(resumed?.runtimeInfo?.sessionId).toBe(session);
    expect(resumed?.runtimeInfo?.extra?.quotaFailure).toBeUndefined();
    await page.goto(buildSchedulesRoute());
    await expect(page.getByText("暂无已结束的计划")).toBeVisible();
    await expect(page.getByText("自动继续")).toHaveCount(0);
    await page.goto(url);
    await expect(page.getByText("因额度上限暂停")).toBeVisible();
    await expect(card).toHaveCount(0);
  } finally {
    await client.close();
    await workspace.cleanup();
  }
});
