import { rename } from "node:fs/promises";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { test, expect, type Page } from "../support/fixtures";
import {
  closeModelPicker,
  drillIntoProvider,
  openModelPicker,
} from "../support/helpers/agent-profiles";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { gotoWorkspace } from "../support/helpers/launcher";
import { openGlobalNewWorkspaceComposer } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";
import { expectRememberedModel, expectSavedSelection } from "../support/helpers/model-memory";

test.use({ e2eDaemonEnvironment: { AIT_E2E_PI: "1" } });
const PROVIDER = "pi";
const MODEL = "e2e/pi-profile-model";
const LABEL = "Pi profile model";

async function rememberModel(page: Page) {
  await page.addInitScript(
    ({ provider, model }) => {
      localStorage.setItem(
        "@paseo:create-agent-preferences",
        JSON.stringify({
          provider,
          providerPreferences: { [provider]: { model } },
        }),
      );
    },
    { provider: PROVIDER, model: MODEL },
  );
}

async function expectRecoveredModelInPicker(page: Page) {
  await openModelPicker(page);
  await page.getByRole("dialog").getByRole("button", { name: "Back", exact: true }).click();
  await drillIntoProvider(page, PROVIDER);
  await expect(
    page.getByTestId("combobox-desktop-container").getByText(LABEL, { exact: true }),
  ).toBeVisible();
  await closeModelPicker(page);
}

async function setProviderAvailability(client: DaemonClient, cwd: string, available: boolean) {
  const bin = process.env.E2E_OFFLINE_PI_BIN!;
  const parked = bin + ".parked";
  await rename(available ? parked : bin, available ? bin : parked);
  for (const scope of [undefined, cwd]) {
    await client.refreshProvidersSnapshot({ cwd: scope, providers: [PROVIDER] });
    await expect
      .poll(
        async () => {
          const snapshot = await client.getProvidersSnapshot(scope ? { cwd: scope } : undefined);
          return snapshot.entries.find((entry) => entry.provider === PROVIDER)?.status;
        },
        { timeout: 30_000 },
      )
      .toBe(available ? "ready" : "unavailable");
  }
}

test("restores the remembered model when a provider recovers after New workspace opens", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({ repoPrefix: "model-recovery-" });
  const client = await connectDaemonClient<DaemonClient>({ clientIdPrefix: "model-recovery" });
  try {
    await rememberModel(page);
    await gotoWorkspace(page, workspace.workspaceId);
    await waitForSidebarHydration(page);
    await openGlobalNewWorkspaceComposer(page);
    await expectRememberedModel(page, LABEL);

    await gotoWorkspace(page, workspace.workspaceId);
    await waitForSidebarHydration(page);
    await setProviderAvailability(client, workspace.repoPath, false);
    await openGlobalNewWorkspaceComposer(page);
    await expect(
      page.getByTestId("combined-model-selector").filter({ visible: true }),
    ).not.toContainText("Loading...");

    await setProviderAvailability(client, workspace.repoPath, true);
    await expectSavedSelection(page, PROVIDER, MODEL);
    await expectRecoveredModelInPicker(page);
    await expectRememberedModel(page, LABEL);
  } finally {
    await client.close();
    const bin = process.env.E2E_OFFLINE_PI_BIN!;
    await rename(bin + ".parked", bin).catch(() => undefined);
    await workspace.cleanup();
  }
});
