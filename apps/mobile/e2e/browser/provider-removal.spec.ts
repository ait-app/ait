import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { ACP_PROVIDER_CATALOG } from "@/data/acp-provider-catalog";
import { buildAcpProviderConfigPatch } from "@/hooks/use-acp-provider-catalog";
import type { Dialog } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { getServerId } from "../support/helpers/server-id";
import {
  expectProviderInstalledInSettings,
  installAcpCatalogProvider,
  openAddProviderArea,
  openSettingsHost,
  openSettingsHostSection,
} from "../support/helpers/settings";

const CUSTOM_PROVIDER = {
  id: "junie",
  name: "Junie",
} as const;

async function removeCustomProvider(client: DaemonClient): Promise<void> {
  await client.patchDaemonConfig({ removeProviders: [CUSTOM_PROVIDER.id] });
}

async function expectProviderSource(
  client: DaemonClient,
  source: "custom" | undefined,
): Promise<void> {
  await expect
    .poll(async () => {
      const snapshot = await client.getProvidersSnapshot();
      return snapshot.entries.find((entry) => entry.provider === CUSTOM_PROVIDER.id)?.source;
    })
    .toBe(source);
}

async function clickRemoveProviderAndAcceptWarning(page: Page): Promise<Dialog> {
  let warning: Dialog | undefined;
  page.once("dialog", (dialog) => {
    warning = dialog;
    expect(dialog.message()).toContain(`Remove ${CUSTOM_PROVIDER.name}?`);
    expect(dialog.message()).toContain("This deletes the provider entry from config.json.");
    void dialog.accept();
  });
  await page.getByTestId(`provider-remove-${CUSTOM_PROVIDER.id}`).click();
  if (!warning) {
    throw new Error("Expected a provider removal confirmation dialog, but none was shown.");
  }
  return warning;
}

test.describe("provider removal", () => {
  test("removes a custom provider and respects the host configuration capability", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const client = await connectDaemonClient<DaemonClient>({
      clientIdPrefix: "provider-removal-e2e",
    });

    try {
      await removeCustomProvider(client);

      await gotoAppShell(page);
      await openSettings(page);
      await openSettingsHost(page, getServerId());
      await openSettingsHostSection(page, getServerId(), "providers");

      await expect(page.getByTestId("provider-actions-claude")).toHaveCount(0);
      // Current Ait hosts persist provider overrides, but do not run arbitrary
      // ACP providers. The catalog and actions must stay hidden on these hosts.
      if (client.getLastServerInfoMessage()?.features?.providerConfiguration === false) {
        await expect(
          page.getByRole("button", { name: "Claude provider details", exact: true }),
        ).toBeVisible();
        await expect(page.getByTestId("host-page-add-provider-card")).toHaveCount(0);
        const entry = ACP_PROVIDER_CATALOG.find(({ id }) => id === CUSTOM_PROVIDER.id)!;
        await client.patchDaemonConfig(buildAcpProviderConfigPatch(entry));
        const installed = await client.getDaemonConfig();
        expect(installed.config.providers[entry.id]).toMatchObject({
          extends: "acp",
          label: CUSTOM_PROVIDER.name,
          command: entry.command,
        });
        await expectProviderSource(client, undefined);
        await removeCustomProvider(client);
        expect((await client.getDaemonConfig()).config.providers[entry.id]).toBeUndefined();
        await expect(page.getByTestId(`provider-actions-${entry.id}`)).toHaveCount(0);
        return;
      }

      await openAddProviderArea(page);
      await installAcpCatalogProvider(page, CUSTOM_PROVIDER.name);
      await expectProviderInstalledInSettings(page, CUSTOM_PROVIDER.name);
      await expectProviderSource(client, "custom");

      await page.getByTestId(`provider-actions-${CUSTOM_PROVIDER.id}`).click();
      await expect(page.getByTestId(`provider-remove-${CUSTOM_PROVIDER.id}`)).toBeVisible();
      await clickRemoveProviderAndAcceptWarning(page);

      await expect(
        page.getByRole("button", {
          name: `${CUSTOM_PROVIDER.name} provider details`,
          exact: true,
        }),
      ).toHaveCount(0);
      await expectProviderSource(client, undefined);
    } finally {
      await removeCustomProvider(client).catch(() => undefined);
      await client.close().catch(() => undefined);
    }
  });
});
