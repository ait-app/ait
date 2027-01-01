import { expect, test } from "../support/fixtures";
import { readClientRequest } from "../support/helpers/ait-frames";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { seedWorkspace } from "../support/helpers/seed-client";

// Exercise the real task board and review page without a GitHub account. The
// counter on the selected tab used to cover the next tab's touch target.
test("narrow GitHub reviews keep tab labels, counters and touch targets separate", async ({
  page,
}) => {
  const workspace = await seedWorkspace({ repoPrefix: "narrow-review-" });
  const pull = {
    number: 1192,
    title: "Keep background follow-up in sync with pull request events",
    url: "https://github.com/example/atlas/pull/1192",
    state: "OPEN",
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
  try {
    await page.setViewportSize({ width: 320, height: 844 });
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
    await page.goto("/tasks");
    await page.getByTestId("task-board-github").click();
    const row = page.getByTestId("github-row-1192");
    await expect(row.or(page.getByTestId("pr-pane-title"))).toBeVisible();
    if (await row.isVisible()) await row.click();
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
  } finally {
    await workspace.cleanup();
  }
});
