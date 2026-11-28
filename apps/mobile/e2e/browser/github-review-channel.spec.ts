import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { expect, test } from "../support/fixtures";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { gotoWorkspace } from "../support/helpers/launcher";
import { seedWorkspace } from "../support/helpers/seed-client";

const stubPem = "-----BEGIN RSA PRIVATE KEY-----\nQUJD\n-----END RSA PRIVATE KEY-----";

test("creates a GitHub review channel without entering an App slug", async ({ page }) => {
  const workspace = await seedWorkspace({ repoPrefix: "github-review-channel-" });
  try {
    await workspace.client.renameProject(workspace.projectId, "Example API");
    const client = workspace.client as unknown as DaemonClient;
    await client.botRequest("bot.setup.request", {
      workspaceId: workspace.workspaceId,
      execution: { provider: "codex", model: "offline-model", modeId: null, thinking: null },
    });
    let submitted: Record<string, unknown> | undefined;
    await page.routeWebSocket(daemonWsRoutePattern(), (browser) => {
      const server = browser.connectToServer();
      browser.onMessage((message) => {
        const request = JSON.parse(message.toString());
        if (request.method !== "bot.channel.github.configure.request") {
          server.send(message);
          return;
        }
        submitted = request.params;
        browser.send(
          JSON.stringify({
            type: "response",
            request_id: request.request_id,
            result: {
              state: "created",
              url: "https://ait.example.com/api/automation/github/demo",
              secret: "fixture-webhook-secret",
              channel: {
                id: request.params.channelId,
                enabled: true,
                deleted: false,
                cursor: null,
                config: {
                  kind: "github",
                  appId: request.params.clientId,
                  installationId: "9",
                  mention: "example-reviewer",
                  privateKeyRef: "env:AIT_SERVER_CREDENTIAL_FIXTURE_PRIVATE_KEY",
                  webhookSecretRef: "env:AIT_SERVER_CREDENTIAL_FIXTURE_WEBHOOK_SECRET",
                  repositories: request.params.repositories,
                },
              },
            },
          }),
        );
      });
      server.onMessage((message) => browser.send(message));
    });

    await page.goto("/settings/about");
    const labs = page.getByTestId("settings-experimental-features");
    if ((await labs.getAttribute("aria-checked")) === "false") await labs.click();
    await expect(labs).toHaveAttribute("aria-checked", "true");
    await gotoWorkspace(page, workspace.workspaceId);
    await page.getByTestId("workspace-new-tab-button").filter({ visible: true }).first().click();
    await page.getByTestId("workspace-new-tab-menu-bot").filter({ visible: true }).click();
    await page.getByTestId("bot-show-settings").click();
    await page.getByTestId("bot-channel-add").click();
    await page.getByTestId("bot-channel-type").getByRole("button").click();
    await page.getByText("GitHub", { exact: true }).last().click();

    const form = page.getByTestId("github-channel-form");
    await form.getByTestId("github-client-id").fill("Iv23example");
    await expect(form.getByTestId("github-mention")).toHaveCount(0);
    await form.locator('[data-testid^="github-repository-name-"]').fill("example/api");
    await form.getByPlaceholder("maintainer, release-manager").fill("maintainer");
    const project = form.getByRole("button", { name: "Ait project (Select a project)" });
    if (await project.count()) {
      await project.click();
      await page.getByText("Example API", { exact: true }).last().click();
    }
    await expect(form).toContainText("Example API");
    await form.getByTestId("github-private-key-paste").click();
    await form.getByTestId("github-private-key-pem").fill(stubPem);
    await form.getByTestId("github-channel-save").click();

    const issued = page.getByTestId("github-channel-issued");
    await expect(issued).toContainText("@example-reviewer review");
    expect(submitted).toMatchObject({ clientId: "Iv23example", privateKey: stubPem });
    expect(submitted).not.toHaveProperty("mention");
  } finally {
    await workspace.cleanup();
  }
});
