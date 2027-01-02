import { rm, writeFile } from "node:fs/promises";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { test, expect, type Page } from "../support/fixtures";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import {
  closeModelPicker,
  expectModelSearchEmptyState,
  expectModelPickerHeight,
  expectModelPickerWidth,
  expectModelSearchResult,
  expectPinnedProfilesHidden,
  openModelPicker,
  readModelPickerHeight,
  readModelPickerWidth,
  searchAllModels,
  seedAgentProfiles,
  seedModelProvider,
  expectSearchResultsVirtualized,
} from "../support/helpers/agent-profiles";
import { expectComposerVisible } from "../support/helpers/composer";
import { clickNewChat, clickNewTerminal, gotoWorkspace } from "../support/helpers/launcher";
import { seedWorkspace } from "../support/helpers/seed-client";

test.use({ e2eDaemonEnvironment: { AIT_E2E_PI: "1" } });
const CODEX_PROVIDER_LABEL = "Codex";

// Its fast model deliberately carries the same label as the Codex provider's, so
// the only thing telling the two result rows apart is the provider name.
const STUDIO = {
  id: "pi",
  label: "pi",
  models: [
    { id: "studio-fast", label: "Ten second stream", description: "Studio quick pass" },
    { id: "studio-deep", label: "Studio deep think", description: "Studio long pass" },
  ],
};

// The cross-provider search lives on the picker's root view, and a profile is
// what keeps the picker opening there.
const ROOT_VIEW_PROFILE = {
  id: "agent_profile_e2e_search_root",
  name: "Search anchor",
  provider: "codex",
};

const LARGE_CATALOG_SIZE = 200;
const LARGE_CATALOG = {
  id: "pi",
  label: "pi",
  models: Array.from({ length: LARGE_CATALOG_SIZE }, (_, index) => ({
    id: `bulk-${index}`,
    label: `Bulk model ${index}`,
    description: `Bulk search result ${index}`,
  })),
};

test.describe("Cross-provider model search", () => {
  test("one query over the picker root reaches every provider and names each result's provider", async ({
    page,
  }) => {
    const provider = await seedModelProvider(STUDIO);
    const profile = await seedAgentProfiles([ROOT_VIEW_PROFILE]);
    const workspace = await seedWorkspace({ repoPrefix: "model-search-providers-" });

    try {
      await test.step("open a draft composer that can reach every provider", async () => {
        await gotoWorkspace(page, workspace.workspaceId);
        await clickNewChat(page);
        await expectComposerVisible(page);
        await openModelPicker(page);
      });
      const restingWidth = await readModelPickerWidth(page);

      await test.step("one query returns the same model label from two providers", async () => {
        await searchAllModels(page, "ten second stream");
        await expectModelSearchResult(page, {
          provider: "codex",
          modelId: "ten-second-stream",
          modelLabel: "Ten second stream",
          providerLabel: CODEX_PROVIDER_LABEL,
        });
        await expectModelSearchResult(page, {
          provider: STUDIO.id,
          modelId: "e2e/studio-fast",
          modelLabel: "Ten second stream",
          providerLabel: STUDIO.label,
        });
        await expectModelPickerWidth(page, restingWidth);
      });

      await test.step("searching by provider name reaches that provider's own models", async () => {
        await searchAllModels(page, "studio deep");
        await expectModelSearchResult(page, {
          provider: STUDIO.id,
          modelId: "e2e/studio-deep",
          modelLabel: "Studio deep think",
          providerLabel: STUDIO.label,
        });
      });

      await test.step("results replace the pinned profiles", async () => {
        await expectPinnedProfilesHidden(page);
      });

      // Search falls back to subsequence matching, so "no matches" needs letters
      // that cannot be picked out of a model label or description in order.
      await test.step("a query with no matches repeats the query back", async () => {
        await searchAllModels(page, "zzz");
        await expectModelSearchEmptyState(page, "zzz");
        await closeModelPicker(page);
      });
    } finally {
      await workspace.cleanup();
      await profile.restore();
      await provider.restore();
    }
  });

  test("desktop search keeps its frame stable and virtualizes a host-wide catalog", async ({
    page,
  }) => {
    const provider = await seedModelProvider(LARGE_CATALOG);
    const profile = await seedAgentProfiles([ROOT_VIEW_PROFILE]);
    const workspace = await seedWorkspace({ repoPrefix: "model-search-large-catalog-" });

    try {
      await test.step("open the host-wide model picker", async () => {
        await gotoWorkspace(page, workspace.workspaceId);
        await clickNewChat(page);
        await expectComposerVisible(page);
        await openModelPicker(page);
      });

      // The provider root fits its short list. Once search starts, the picker
      // uses the full catalog height through subsequent edits.
      await searchAllModels(page, "bulk");
      await expectSearchResultsVirtualized(page, {
        provider: LARGE_CATALOG.id,
        total: LARGE_CATALOG_SIZE,
      });
      const restingHeight = await readModelPickerHeight(page);
      const restingWidth = await readModelPickerWidth(page);

      await test.step("a broad query renders only the visible result window", async () => {
        await searchAllModels(page, "bulk model");
        await expectSearchResultsVirtualized(page, {
          provider: LARGE_CATALOG.id,
          total: LARGE_CATALOG_SIZE,
        });
        await expectModelPickerHeight(page, restingHeight);
        await expectModelPickerWidth(page, restingWidth);
      });

      await test.step("narrowing to one result does not resize the picker", async () => {
        await searchAllModels(page, "bulk model 199");
        await expectModelSearchResult(page, {
          provider: LARGE_CATALOG.id,
          modelId: "e2e/bulk-199",
          modelLabel: "Bulk model 199",
          providerLabel: LARGE_CATALOG.label,
        });
        await expectModelPickerHeight(page, restingHeight);
        await expectModelPickerWidth(page, restingWidth);
      });
    } finally {
      await workspace.cleanup();
      await profile.restore();
      await provider.restore();
    }
  });
});

function piCatalog() {
  const binary = process.env.E2E_OFFLINE_PI_BIN;
  if (!binary) throw new Error("Missing worker Pi fixture");
  return binary + ".models";
}

const repeatedModel = "Gemini 3.5 Flash";
const configuredModel = "Configured model";
const catalogId = "e2e/pi-profile-model";

// Modern Pi rejects duplicate IDs during discovery. Replay a legacy duplicate on
// the wire after discovery so the actual client, saved draft and UI all see it.
async function repeatCatalogRows(page: Page) {
  const injected = new Set<string>();
  await page.routeWebSocket(daemonWsRoutePattern(), (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      if (typeof message === "string" && message.startsWith("{")) {
        const frame = JSON.parse(message);
        const payload =
          frame.type === "response"
            ? frame.result
            : frame.method === "providers_snapshot_update" ||
                frame.method === "provider.snapshot.update"
              ? frame.params
              : null;
        if (Array.isArray(payload?.entries)) {
          const models = payload.entries.find(
            (entry: { provider?: string }) => entry.provider === "pi",
          )?.models;
          const model = models?.find((row: { id: string }) => row.id === catalogId);
          if (model?.label === repeatedModel || model?.label === configuredModel) {
            // A configured row takes precedence over a native row with the same ID.
            models.push({ ...model, label: repeatedModel, isDefault: false });
            if (model.label === configuredModel) model.isDefault = true;
            injected.add(model.label);
            ws.send(JSON.stringify(frame));
            return;
          }
        }
      }
      ws.send(message);
    });
  });
  return injected;
}

async function setRuntimeCatalog(client: DaemonClient, name: string, cwd: string) {
  await writeFile(piCatalog(), JSON.stringify([{ provider: "e2e", id: "pi-profile-model", name }]));
  await client.refreshProvidersSnapshot({ providers: ["pi"], cwd });
  await expect
    .poll(
      async () =>
        (await client.getProvidersSnapshot({ cwd })).entries.find(
          (entry) => entry.provider === "pi",
        )?.models,
      { timeout: 30_000 },
    )
    .toMatchObject([{ id: catalogId, label: name }]);
}
async function reloadSavedDraft(page: Page) {
  await page.evaluate(() =>
    localStorage.setItem(
      "@paseo:e2e-disable-default-seed-once",
      localStorage.getItem("@paseo:e2e-seed-nonce")!,
    ),
  );
  await page.reload();
  await expectComposerVisible(page);
}
async function expectOneCatalogChoice(page: Page, label: string) {
  await openModelPicker(page);
  if (!(await page.getByTestId("model-search-all-input").isVisible())) {
    await page.getByRole("button", { name: "Back", exact: true }).click();
  }
  await searchAllModels(page, label);
  const row = page.getByTestId("model-row-pi-" + catalogId);
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(label);
  await closeModelPicker(page);
}

const catalogTest = test.extend<{ catalogClient: DaemonClient }>({
  catalogClient: async ({ e2eWorker }, provide) => {
    void e2eWorker;
    const client = await connectDaemonClient<DaemonClient>({ clientIdPrefix: "catalog-models" });
    try {
      await provide(client);
    } finally {
      try {
        await rm(piCatalog(), { force: true });
      } finally {
        await client.close();
      }
    }
  },
});

catalogTest(
  "New Agent and saved drafts stay usable with repeated runtime model rows",
  async ({ page, withWorkspace, catalogClient: client }, testInfo) => {
    const workspace = await withWorkspace({ prefix: "catalog-models-" });
    const injected = await repeatCatalogRows(page);
    await test.step("open a draft with a one-row runtime catalog", async () => {
      await setRuntimeCatalog(client, "Pi profile model", workspace.repoPath);
      await gotoWorkspace(page, workspace.workspaceId);
      await clickNewChat(page);
      await expectComposerVisible(page);
    });
    await test.step("open New Agent after the provider publishes repeated model rows", async () => {
      await clickNewTerminal(page);
      await setRuntimeCatalog(client, repeatedModel, workspace.repoPath);
      await clickNewChat(page);
      await expectComposerVisible(page);
      await expectOneCatalogChoice(page, repeatedModel);
      expect(injected.has(repeatedModel)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath("duplicate-catalog-draft.png") });
    });
    await test.step("reopen the saved draft with the same catalog", async () => {
      await reloadSavedDraft(page);
      await expectOneCatalogChoice(page, repeatedModel);
      expect(injected.has(repeatedModel)).toBe(true);
    });
    await test.step("retain configured model overrides when runtime IDs repeat", async () => {
      await setRuntimeCatalog(client, configuredModel, workspace.repoPath);
      await reloadSavedDraft(page);
      await expectOneCatalogChoice(page, configuredModel);
      expect(injected.has(configuredModel)).toBe(true);
    });
  },
);
