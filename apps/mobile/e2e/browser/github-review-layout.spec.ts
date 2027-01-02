import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { readClientRequest } from "../support/helpers/ait-frames";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";

const tags = ["client-side-rendering-and-accessibility", "infrastructure and release engineering"];

// Exercise the real task board and review page without a GitHub account.
test.beforeEach(async ({ page, withWorkspace }) => {
  await withWorkspace({ prefix: "narrow-review-" });
  await page.addInitScript(() =>
    localStorage.setItem("@paseo:app-settings", JSON.stringify({ language: "en" })),
  );
  const pull = {
    number: 1192,
    title: "Keep background follow-up in sync with pull request events",
    url: "https://github.com/example/atlas/pull/1192",
    state: "OPEN",
    labels: tags.map((name) => ({ name })),
    author: { login: "sam" },
    reviewers: { jo: "PENDING" },
    checkStatuses: ["failure", "failure", "success"],
    reviewDecision: "REVIEW_REQUIRED",
  };
  const headSha = "a".repeat(40);
  const prStatus = {
    ...pull,
    state: "open",
    baseRefName: "main",
    headRefName: "feature/github-event-listening-and-background-follow-up",
    headSha,
    isMerged: false,
    checks: [{ name: "build", status: "success", url: null }],
  };
  await page.routeWebSocket(daemonWsRoutePattern(), (browser) => {
    const server = browser.connectToServer();
    server.onMessage((message) => browser.send(message));
    browser.onMessage((message) => {
      const request = readClientRequest(message);
      if (request?.type === "checkout.github.browse.request") {
        const results: Partial<Record<typeof request.action, unknown>> = {
          identity: { scope: "example/atlas" },
          list: { repository: "example/atlas", items: request.kind === "pr" ? [pull] : [] },
          detail: { ...pull, prStatus },
          commits: { items: [] },
        };
        const data = results[request.action] ?? null;
        browser.send(
          JSON.stringify({
            type: "response",
            request_id: request.requestId,
            result: { data, error: null },
          }),
        );
      } else if (request?.type === "checkout.pr.timeline.request") {
        const summary = {
          url: pull.url,
          body: "Review changes",
          author: null,
          headSha,
          baseSha: "b".repeat(40),
          updatedAt: "2026-01-01T00:00:00Z",
          commitCount: 12,
          additions: 5,
          deletions: 3,
          changedFiles: 4,
          reviewers: {},
          assignees: [],
          labels: [],
          issues: [],
          bots: [],
          threads: {},
        };
        const result = {
          summary,
          prNumber: pull.number,
          items: [
            {
              id: "1",
              kind: "comment",
              author: "reviewer",
              body: "Looks good",
              createdAt: 1,
              url: pull.url + "#issuecomment-1",
            },
          ],
        };
        browser.send(JSON.stringify({ type: "response", request_id: request.requestId, result }));
      } else {
        server.send(message);
      }
    });
  });
  await page.route("https://github.com/**", (route) => route.abort());
});

async function openGithub(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 });
  await page.goto("/tasks");
  await page.getByTestId("task-board-github").click();
  const row = page.getByTestId("github-row-1192");
  if (width < 730) {
    const back = page.getByTestId("github-back");
    await expect(row.or(back)).toBeVisible();
    if (await back.isVisible()) await back.click();
  } else {
    await page.getByTestId("github-toggle-table").click();
  }
  await expect(row).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return row;
}

function refresh(page: Page) {
  return page
    .getByTestId("github-repository")
    .getByRole("button", { name: "Refresh", exact: true })
    .first();
}

test("repository controls have equal space above and below", async ({ page }) => {
  await openGithub(page, 320);
  const repo = page.getByTestId("github-repository");
  const header = repo.locator(":scope > *").first();
  const box = await header.boundingBox();
  const button = await refresh(page).boundingBox();
  const top = button!.y - box!.y;
  const bottom = box!.y + box!.height - button!.y - button!.height;
  expect(top).toBeGreaterThan(0);
  expect(Math.abs(top - bottom)).toBeLessThanOrEqual(1);
});

test("compact titles take two lines before labels and never clip a label", async ({ page }) => {
  const row = await openGithub(page, 320);
  const title = page.getByTestId("github-title-1192");
  const box = await title.boundingBox();
  const lineHeight = await title.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
  expect.soft(box!.height).toBeGreaterThan(lineHeight);
  expect.soft(box!.width).toBeGreaterThan((await row.boundingBox())!.width * 0.75);
  for (const name of tags) {
    const chip = page.getByText(name, { exact: true });
    if (await chip.isVisible()) {
      expect.soft((await chip.boundingBox())!.y).toBeGreaterThanOrEqual(box!.y + box!.height);
      expect.soft(await chip.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
  }
});

test("table icons start at the text edge of their column headers", async ({ page }) => {
  await openGithub(page, 1512);
  const header = page.getByTestId("github-table-header");
  async function aligned(label: string, content: Locator) {
    const left = await header.getByText(label, { exact: true }).evaluate((el) => {
      const text = document.createRange();
      text.selectNodeContents(el);
      return text.getBoundingClientRect().left;
    });
    const box = await content.boundingBox();
    expect.soft(Math.abs(box!.x - left), label).toBeLessThanOrEqual(1);
  }
  await aligned(
    "Reviewers",
    page.getByRole("button", { name: "jo", exact: true }).locator(":scope > *").first(),
  );
  await aligned("Checks", page.getByTestId("github-checks-1192").locator("svg"));
  await aligned(
    "Merge",
    page
      .getByRole("button", { name: /^Merge status #1192/ })
      .locator("svg")
      .first(),
  );
});

test("compact detail replaces the repository picker with Back next to Refresh", async ({
  page,
}) => {
  const row = await openGithub(page, 320);
  await row.click();
  const back = page.getByTestId("github-back");
  await expect(back).toBeVisible();
  const backBox = await back.boundingBox();
  const refreshBox = await refresh(page).boundingBox();
  const backCenter = backBox!.y + backBox!.height / 2;
  const refreshCenter = refreshBox!.y + refreshBox!.height / 2;
  expect.soft(Math.abs(backCenter - refreshCenter)).toBeLessThanOrEqual(1);
  const repository = page.getByText("example/atlas", { exact: true });
  await expect(repository).toBeHidden();
  await back.click();
  await expect(row).toBeVisible();
  await expect(repository).toBeVisible();
});

test("compact filters stay on one line and reveal the selection on return", async ({ page }) => {
  const row = await openGithub(page, 320);
  const assigned = page.getByRole("button", { name: "Assigned to me", exact: true });
  const authored = page.getByRole("button", { name: "Created by me", exact: true });
  const first = await assigned.boundingBox();
  const last = await authored.boundingBox();
  expect(Math.abs(first!.y - last!.y)).toBeLessThanOrEqual(1);
  await authored.click();
  await expect(page.getByTestId("github-matches")).toBeVisible();
  await row.click();
  await page.getByTestId("github-back").click();
  await expect(authored).toBeInViewport({ ratio: 0.99 });
});

// The counter on the selected tab used to cover the next tab's touch target.
test("narrow GitHub reviews keep tab labels, counters and touch targets separate", async ({
  page,
}) => {
  const row = await openGithub(page, 320);
  await row.click();
  const tabs = page.getByTestId(/^pr-tab-/);
  const commits = page.getByTestId("pr-tab-commits");
  await expect(commits).toContainText("12");
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() =>
        tabs.evaluateAll(
          (nodes) =>
            nodes.length === 4 &&
            nodes.every((tab) => {
              const box = tab.getBoundingClientRect();
              const target = document.elementFromPoint(
                box.x + box.width / 2,
                box.y + box.height / 2,
              );
              return (
                box.left >= 0 &&
                box.right <= innerWidth &&
                tab.contains(target) &&
                tab.scrollWidth <= tab.clientWidth + 1
              );
            }),
        ),
      )
      .toBe(true);
    await commits.click();
    await expect(page.getByTestId("gh-commits")).toBeVisible();
    await page.getByTestId("pr-tab-conversation").click();
    await expect(page.getByTestId("gh-conversation")).toBeVisible();
  }
});
