import { test as base, devices, expect, type Page } from "@playwright/test";
import { createHeadlessAitd, type HeadlessAitd } from "./headless-aitd";
import { startTestCenter, type TestCenter } from "./test-center";

/**
 * The onboarding journey is one browser session walked through in order, so its page, the test
 * center and the daemon live for the whole worker. Nothing is seeded: the browser starts without
 * storage, and the only host it ever learns about is the one the daemon publishes.
 */
export const test = base.extend<
  { failureEvidence: void },
  { center: TestCenter; aitd: HeadlessAitd; app: Page; browserLog: string[] }
>({
  center: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright requires destructuring for fixture dependency discovery.
    async ({}, provide) => {
      const metroPort = Number(process.env.E2E_METRO_PORT);
      if (!metroPort) throw new Error("E2E_METRO_PORT not set - globalSetup must run first");
      const center = await startTestCenter({ metroPort });
      try {
        await provide(center);
      } finally {
        await center.close();
      }
    },
    { scope: "worker" },
  ],
  aitd: [
    async ({ center }, provide) => {
      const aitd = await createHeadlessAitd({ centerUrl: center.apiUrl });
      try {
        await provide(aitd);
      } finally {
        await aitd.dispose();
      }
    },
    { scope: "worker" },
  ],
  // oxlint-disable-next-line no-empty-pattern -- Playwright requires destructuring for fixture dependency discovery.
  browserLog: [async ({}, provide) => provide([]), { scope: "worker" }],
  app: [
    async ({ browser, center, browserLog }, provide) => {
      const context = await browser.newContext({
        ...devices["Desktop Chrome"],
        baseURL: center.origin,
      });
      // Same guardrail as support/fixtures.ts: never reach a developer's own daemon.
      await context.route(/:(6767|6768|7316)\b/, (route) => route.abort());
      const page = await context.newPage();
      page.on("console", (message) => {
        browserLog.push(`[console:${message.type()}] ${message.text()}`);
      });
      page.on("pageerror", (error) => {
        browserLog.push(`[pageerror] ${error.message}`);
      });
      try {
        await provide(page);
      } finally {
        await context.close();
      }
    },
    { scope: "worker" },
  ],
  failureEvidence: [
    async ({ app, browserLog }, provide, testInfo) => {
      await provide();
      if (testInfo.status === testInfo.expectedStatus) return;
      await testInfo.attach("screenshot", {
        body: await app.screenshot(),
        contentType: "image/png",
      });
      await testInfo.attach("browser-console", {
        body: `${app.url()}\n${browserLog.join("\n")}`,
        contentType: "text/plain",
      });
    },
    { auto: true },
  ],
});

export { expect, type Page };
