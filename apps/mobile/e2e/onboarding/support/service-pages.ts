import { expect, type Page } from "@playwright/test";
import type { AitdLogin } from "./headless-aitd";

export interface Account {
  name: string;
  email: string;
  password: string;
}

/** Create an account on the stand-in `/login` page; the page then asks the user to sign in. */
export async function signUp(page: Page, account: Account): Promise<void> {
  await page.getByLabel("Name", { exact: true }).fill(account.name);
  await page.getByLabel("New account email").fill(account.email);
  await page.getByLabel("New account password").fill(account.password);
  await page.getByTestId("signup-submit").click();
  await expect(page.getByTestId("login-notice")).toContainText(account.email);
}

export async function signIn(page: Page, account: Account): Promise<void> {
  await page.getByLabel("Email", { exact: true }).fill(account.email);
  await page.getByLabel("Password", { exact: true }).fill(account.password);
  await page.getByTestId("signin-submit").click();
}

/**
 * Approve the code `aitd login` printed, in a second tab of the signed-in browser. The CLI names
 * the official entry's approval page whatever `AIT_CENTER_URL` says (`approval_uri()` in
 * bins/daemon/src/device/http.rs), so the same path is opened on the stand-in.
 */
export async function approveMachine(
  page: Page,
  input: { centerOrigin: string; login: AitdLogin; machineName: string },
): Promise<void> {
  const tab = await page.context().newPage();
  try {
    await tab.goto(`${input.centerOrigin}${new URL(input.login.verificationUrl).pathname}`);
    await tab.getByLabel("Code").fill(input.login.userCode);
    await expect(tab.getByTestId("device-machine")).toBeHidden();
    await tab.getByTestId("device-continue").click();
    await expect(tab.getByTestId("device-machine-name")).toHaveText(input.machineName);
    await tab.getByTestId("device-approve").click();
    await expect(tab.getByTestId("device-result")).toContainText("Authorized");
    await expect(tab.getByTestId("device-machine")).toBeHidden();
  } finally {
    await tab.close();
  }
}
