import { expect, test, type Page } from "../support/fixtures";
import { expectComposerVisible } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { installProviderUsageFixture } from "../support/helpers/provider-usage";

const MOBILE_VIEWPORT = { width: 390, height: 844 };

async function openMockAgent(page: Page, viewport = MOBILE_VIEWPORT) {
  await page.setViewportSize(viewport);
  const session = await seedMockAgentWorkspace({
    repoPrefix: "provider-usage-tooltip-",
    title: "Provider usage tooltip e2e",
    initialPrompt: "emit 1 coalesced agent stream update for provider usage tooltip.",
  });
  await openAgentRoute(page, session);
  await expectComposerVisible(page);
  await expect(page.getByTestId("context-window-meter")).toBeVisible({ timeout: 30_000 });
  return session;
}

test.describe("provider usage tooltip", () => {
  test("fetches usage when the compact context sheet opens and renders the active provider", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const usageFixture = await installProviderUsageFixture(page, [
      {
        fetchedAt: "2026-06-19T00:00:00.000Z",
        providers: [
          {
            providerId: "codex",
            displayName: "Offline Codex",
            status: "available",
            planLabel: "Test plan",
            windows: [
              {
                id: "session",
                label: "Session",
                usedPct: 42,
                remainingPct: 58,
                resetsAt: "2026-06-19T05:00:00.000Z",
              },
            ],
          },
        ],
      },
    ]);
    const session = await openMockAgent(page);
    try {
      expect(usageFixture.requestedAgents()).toEqual([]);

      await page.getByTestId("context-window-meter").click();
      const details = page.getByRole("dialog");
      await expect.poll(usageFixture.requestedAgents).toEqual([session.agentId]);

      await expect(details.getByText("Offline Codex", { exact: true })).toBeVisible({
        timeout: 10_000,
      });
      await expect(details.getByText("Test plan")).toBeVisible();
      await expect(details.getByText("Session", { exact: true })).toBeVisible();
      await expect(details.getByText("42%")).toBeVisible();
    } finally {
      await session.cleanup();
    }
  });

  test("refreshes usage again each time the tooltip is shown", async ({ page }) => {
    test.setTimeout(180_000);
    const usageFixture = await installProviderUsageFixture(page, [
      {
        fetchedAt: "2026-06-19T00:00:00.000Z",
        providers: [
          {
            providerId: "codex",
            displayName: "Offline Codex",
            status: "available",
            planLabel: "Test plan",
            windows: [{ id: "session", label: "Session", usedPct: 41 }],
          },
        ],
      },
      {
        fetchedAt: "2026-06-19T00:01:00.000Z",
        providers: [
          {
            providerId: "codex",
            displayName: "Offline Codex",
            status: "available",
            planLabel: "Test plan",
            windows: [{ id: "session", label: "Session", usedPct: 64 }],
          },
        ],
      },
    ]);
    const session = await openMockAgent(page, { width: 1280, height: 900 });
    try {
      const details = page.getByTestId("context-window-details");
      const meter = page.getByTestId("context-window-meter");

      await meter.hover();
      await expect.poll(usageFixture.requestedAgents).toEqual([session.agentId]);
      await expect(details.getByText("41%")).toBeVisible({ timeout: 10_000 });

      await page.mouse.move(0, 0);
      await expect(details.getByText("Offline Codex", { exact: true })).toHaveCount(0);

      await meter.hover();
      await expect.poll(usageFixture.requestedAgents).toEqual([session.agentId, session.agentId]);
      await expect(details.getByText("64%")).toBeVisible();
    } finally {
      await session.cleanup();
    }
  });
});
