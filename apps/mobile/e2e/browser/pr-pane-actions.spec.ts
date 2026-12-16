import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "../support/fixtures";
import { gotoWorkspace } from "../support/helpers/launcher";
import { expectPrPaneState, openPrPane } from "../support/helpers/pr-pane";
import { createTempGitRepo } from "../support/helpers/workspace";
import {
  connectWorkspaceSetupClient,
  openProjectViaDaemon,
} from "../support/helpers/workspace-setup";

for (const action of ["merge", "close"] as const) {
  test(`publish a draft and ${action} it from the PR panel`, async ({ page }, testInfo) => {
    const originUrl = "https://github.com/paseo-e2e/local-fixture.git";
    const repo = await createTempGitRepo("pr-actions-", {
      withRemote: true,
      branches: ["feature"],
      originUrl,
      files: [{ path: ".gitignore", content: "/remote.git/\n/native-requests.jsonl\n" }],
    });
    const client = await connectWorkspaceSetupClient();
    try {
      // The worker's gh fixture reads the raw URL. Keep all Git traffic on the local bare repo.
      execFileSync("git", ["config", `url.${repo.path}/remote.git.insteadOf`, originUrl], {
        cwd: repo.path,
      });
      execFileSync("git", ["remote", "set-head", "origin", "main"], { cwd: repo.path });
      execFileSync("git", ["switch", "feature"], { cwd: repo.path });
      await writeFile(path.join(repo.path, ".git/fixture-pr-state"), "DRAFT");
      const workspace = await openProjectViaDaemon(client, repo.path);
      await gotoWorkspace(page, workspace.id);
      await openPrPane(page);
      await expectPrPaneState(page, "draft");
      await expect(page.getByTestId("pr-pane-merge")).toHaveCount(0);
      await page.getByTestId("pr-pane").screenshot({ path: testInfo.outputPath("draft.png") });
      await page.getByTestId("pr-pane-ready").click();
      await expectPrPaneState(page, "open");
      await expect(page.getByTestId("pr-pane-ready")).toHaveCount(0);
      expect(
        execFileSync("git", ["status", "--porcelain"], { cwd: repo.path, encoding: "utf8" }),
      ).toBe("");
      await expect(page.getByTestId("pr-pane-merge")).toBeEnabled();
      await page.getByTestId("pr-pane").screenshot({ path: testInfo.outputPath("open.png") });

      const button = page.getByTestId(`pr-pane-${action}`);
      page.once("dialog", (dialog) => dialog.dismiss());
      await button.click();
      await expectPrPaneState(page, "open");
      page.once("dialog", (dialog) => dialog.accept());
      await button.click();
      await expectPrPaneState(page, action === "merge" ? "merged" : "closed");
      await expect(page.getByTestId("pr-pane-merge")).toHaveCount(0);
      await expect(page.getByTestId("pr-pane-close")).toHaveCount(0);
    } finally {
      await client.close();
      await repo.cleanup();
    }
  });
}
