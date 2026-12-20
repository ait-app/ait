import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  addProjectFlow,
  addProjectFlowInput,
  chooseAddProjectMethod,
  expectAddProjectPage,
  openAddProjectFlow,
} from "../support/helpers/add-project-flow";
import { submitMessage } from "../support/helpers/composer";
import { expect, test, type Page } from "./support/fixtures";
import { approveMachine, signIn, signUp, type Account } from "./support/service-pages";

// A new user's whole first session, in order, in one browser that starts without any storage.
// Real: the web client bundle in console mode and the `aitd` binary. Stand-in: the online
// service (support/test-center.ts). Each test continues where the previous one stopped.
test.describe.configure({ mode: "serial" });

const ACCOUNT: Account = {
  name: "Ada Newcomer",
  email: "ada@example.test",
  password: "correct horse battery staple",
};
const HOST_NAME = "ada-build-box";
const TOKEN_KEY = "ait.access-token";
const FIRST_PROMPT = "Hello from my first workspace";
const SECOND_PROMPT = "A follow-up after the reload";
const THIRD_PROMPT = "Still there after the restart?";
// `agentStream.pendingUpdate`: the timeline is shown from the client's copy.
const STALE_NOTICE = "Saved messages · pending update";

let projectRoot = "";
let projectPath = "";
let serverId = "";
let workspaceUrl = "";

function savedToken(page: Page): Promise<string | null> {
  return page.evaluate((key) => localStorage.getItem(key), TOKEN_KEY);
}

function loginUrl(origin: string): string {
  return `${origin}/login?client=1`;
}

function hostStatus(page: Page) {
  return page.getByTestId(`sidebar-host-row-${serverId}`);
}

test.beforeAll(async () => {
  projectRoot = await mkdtemp(path.join(tmpdir(), "ait-e2e-onboarding-project-"));
  projectPath = path.join(projectRoot, "first-project");
  await mkdir(projectPath);
  await writeFile(path.join(projectPath, "README.md"), "# First project\n");
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "."],
    ["-c", "user.name=Ada", "-c", "user.email=ada@example.test", "commit", "-q", "-m", "Start"],
  ]) {
    execFileSync("git", args, { cwd: projectPath });
  }
});

test.afterAll(async () => {
  if (projectRoot) await rm(projectRoot, { recursive: true, force: true });
});

test("a browser without a session is sent to the service sign-in page", async ({ app, center }) => {
  await app.goto("/");

  await expect(app).toHaveURL(loginUrl(center.origin), { timeout: 60_000 });
  expect(await savedToken(app)).toBeNull();
});

test("the user signs up, signs in and lands on the welcome page", async ({ app, center }) => {
  await signUp(app, ACCOUNT);
  await signIn(app, { ...ACCOUNT, password: "not the password" });
  await expect(app.getByTestId("login-error")).toHaveText("Wrong email or password.");
  await expect(app).toHaveURL(loginUrl(center.origin));

  await signIn(app, ACCOUNT);

  // Signed in but without a host, the client waits on its splash and then offers onboarding.
  await expect(app).toHaveURL(`${center.origin}/welcome`, { timeout: 60_000 });
  expect(await savedToken(app)).not.toBeNull();
  await expect(app.getByTestId("welcome-screen")).toContainText("Welcome to Ait");
  await expect(app.getByTestId("welcome-screen")).toContainText(
    "Connect your computer to get started",
  );
  // The hosted client reaches hosts only through the online service.
  await expect(app.getByTestId("welcome-account-relay")).toBeVisible();
  await expect(app.getByTestId("welcome-direct-connection")).toHaveCount(0);
  await expect(app.getByTestId("welcome-remote-ssh")).toHaveCount(0);
});

test("the welcome page shows the signed-in account", async ({ app }) => {
  await app.getByTestId("welcome-account-relay").click();

  const panel = app.getByTestId("account-host-panel");
  await expect(panel).toContainText(ACCOUNT.name);
  await expect(panel).toContainText("Online");
  await expect(panel.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(app.getByTestId("account-unified-login")).toHaveCount(0);

  await app.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});

test("a reload before any host exists keeps the session", async ({ app, center }) => {
  await app.reload();

  await expect(app).toHaveURL(`${center.origin}/welcome`, { timeout: 60_000 });
  await expect(app.getByTestId("welcome-account-relay")).toBeVisible();
});

test("aitd login is approved by the signed-in account", async ({ app, aitd, center }) => {
  const before = await aitd.status();
  expect(before.credentials_present).toBe(false);
  expect(before.center).toBe(center.apiUrl);

  const login = await aitd.login(HOST_NAME);
  expect(new URL(login.verificationUrl).pathname).toBe("/auth/device");
  expect(login.userCode).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
  await approveMachine(app, { centerOrigin: center.origin, login, machineName: HOST_NAME });

  const result = await login.finished;
  expect(result.code, result.output).toBe(0);
  expect(result.output).toMatch(/Authorized Host [0-9a-f-]{36}\. Start with aitd run\./);
  const after = await aitd.status();
  expect(after.credentials_present).toBe(true);
  expect(after.runtime_snapshot).toBeNull();
  serverId = after.server_id ?? "";
  expect(serverId).not.toBe("");

  // Authorized is not running: the client still has no host to open.
  await expect(app).toHaveURL(`${center.origin}/welcome`);
  await expect(app.getByTestId("welcome-account-relay")).toBeVisible();
});

test("aitd run brings the host online and opens the client", async ({ app, aitd, center }) => {
  aitd.start();
  await expect
    .poll(async () => (await aitd.status()).runtime_snapshot?.phase, { timeout: 60_000 })
    .toBe("running");

  // The welcome page leaves on its own once a host of the account is connected.
  await expect(app).toHaveURL(`${center.origin}/open-project`, { timeout: 60_000 });
  await expect(app.getByTestId("sidebar-project-empty-state")).toBeVisible();
  await expect(app.getByTestId("sidebar-account-name")).toHaveText(ACCOUNT.name);
  // The test account has no expiry: Pro with no end date.
  await expect(app.getByTestId("sidebar-account-pro")).toHaveText("Pro");
  // Signed in, the account button replaces the footer's own Settings button.
  await expect(app.getByTestId("sidebar-settings")).toHaveCount(0);

  await app.getByTestId("sidebar-hosts-trigger").click();
  await expect(hostStatus(app)).toContainText(HOST_NAME);
  await expect(hostStatus(app)).toContainText("Online relay");
  await app.keyboard.press("Escape");
  await expect(hostStatus(app)).toBeHidden();
});

test("a project path that does not exist is refused", async ({ app }) => {
  await openAddProjectFlow(app);
  await expect(addProjectFlow(app)).toContainText(HOST_NAME);
  await chooseAddProjectMethod(app, "directory-search");

  await addProjectFlowInput(app).fill(path.join(projectRoot, "no-such-directory"));
  await app.keyboard.press("Enter");

  await expect(app.getByTestId("add-project-flow-error")).toHaveText("Directory not found");
  await expectAddProjectPage(app, "directory-search");
  await expect(app.getByTestId("sidebar-project-empty-state")).toBeVisible();
});

test("the user opens their first project", async ({ app }) => {
  await addProjectFlowInput(app).fill(projectPath);
  await expect(app.getByTestId("add-project-flow-results")).toContainText("Open this path");
  await app.keyboard.press("Enter");

  await expect(app).toHaveURL(/\/new\?.*projectId=/u, { timeout: 30_000 });
  const url = new URL(app.url());
  expect(url.searchParams.get("serverId")).toBe(serverId);
  expect(url.searchParams.get("dir")).toBe(projectPath);
  await expect(app.getByRole("button", { name: "Workspace project" })).toContainText(
    "first-project",
  );
  await expect(app.getByRole("group", { name: "first-project" })).toBeVisible();
  await expect(app.getByTestId("sidebar-project-empty-state")).toHaveCount(0);
});

test("a workspace cannot be created before a model is chosen", async ({ app }) => {
  const composer = app.getByRole("textbox", { name: "Message agent..." });
  await expect(composer).toBeEditable({ timeout: 30_000 });
  await composer.fill(FIRST_PROMPT);
  await app.getByTestId("message-input-root").getByRole("button", { name: "Create" }).click();

  await expect(app.getByRole("alert").filter({ hasText: "Select a model" })).toBeVisible();
  await expect(app).toHaveURL(/\/new\?/u);
  await expect(composer).toHaveValue(FIRST_PROMPT);
});

test("the user creates their first workspace and gets a reply", async ({ app, center }) => {
  await app.getByRole("button", { name: /Select model/ }).click();
  await app
    .getByRole("dialog")
    .getByRole("button", { name: /Offline model/ })
    .click();
  await app.getByTestId("message-input-root").getByRole("button", { name: "Create" }).click();

  await expect(app).toHaveURL(new RegExp(`/h/${serverId}/workspace/`), { timeout: 60_000 });
  await expect(app.getByText(FIRST_PROMPT, { exact: true }).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(app.getByText(`Echo: ${FIRST_PROMPT}`, { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  workspaceUrl = app.url();
  expect(workspaceUrl.startsWith(center.origin)).toBe(true);
  await expect(app.locator(`[data-testid^="sidebar-workspace-row-${serverId}:"]`)).toHaveCount(1);
});

test("a reload restores the session, the host and the workspace", async ({ app }) => {
  await app.reload();

  await expect(app).toHaveURL(workspaceUrl, { timeout: 60_000 });
  await expect(app.getByText(`Echo: ${FIRST_PROMPT}`, { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  await expect(app.getByTestId("sidebar-account-name")).toHaveText(ACCOUNT.name);
  await expect(app.locator(`[data-testid^="sidebar-workspace-row-${serverId}:"]`)).toHaveCount(1);

  await submitMessage(app, SECOND_PROMPT);
  await expect(app.getByText(`Echo: ${SECOND_PROMPT}`, { exact: true })).toBeVisible({
    timeout: 60_000,
  });
});

test("settings show the account and how the host is connected", async ({ app }) => {
  await app.getByTestId("sidebar-account").click();
  await app.getByTestId("sidebar-account-settings").click();
  await expect(app).toHaveURL(/\/settings\/general$/);

  const navigation = app.getByRole("navigation", { name: "Settings" });
  await navigation.getByRole("button", { name: "Online Service" }).click();
  const service = app.getByTestId("settings-online-service");
  await expect(service).toContainText(ACCOUNT.name);
  await expect(app.getByTestId("account-info-login-name")).toContainText(ACCOUNT.email);
  await expect(app.getByTestId("account-info-pro")).toContainText("No end date");
  await expect(service).toContainText("Online");

  await expect(navigation.getByRole("button", { name: "Switch host" })).toContainText(HOST_NAME);
  await navigation.getByRole("button", { name: "Connections" }).click();
  await expect(app.getByTestId("host-page-connections-card")).toContainText("Online relay");

  await app.getByTestId("settings-back-to-workspace").click();
  await expect(app).toHaveURL(workspaceUrl);
});

test("stopping aitd takes the host offline in the client", async ({ app, aitd }) => {
  await expect(app.getByText(STALE_NOTICE)).toHaveCount(0);

  await aitd.stop();

  const status = await aitd.status();
  expect(status.runtime_snapshot?.phase).toBe("stopped");
  expect(status.runtime_process_alive).toBe(false);
  expect(status.credentials_present).toBe(true);
  // What was already loaded stays readable, marked as not current.
  await expect(app.getByText(STALE_NOTICE)).toBeVisible({ timeout: 30_000 });
  await expect(app.getByText(`Echo: ${FIRST_PROMPT}`, { exact: true })).toBeVisible();
  await app.getByTestId("sidebar-hosts-trigger").click();
  await expect(app.getByTestId("sidebar-host-add")).toBeVisible();
  await expect(hostStatus(app)).toHaveCount(0);
  await app.keyboard.press("Escape");
  await expect(app.getByTestId("sidebar-host-add")).toBeHidden();
});

test("restarting aitd brings the host back without a new login", async ({ app, aitd }) => {
  aitd.start();
  await expect
    .poll(async () => (await aitd.status()).runtime_snapshot?.phase, { timeout: 60_000 })
    .toBe("running");

  await expect(app.getByText(STALE_NOTICE)).toHaveCount(0, { timeout: 60_000 });
  await expect(app.locator(`[data-testid^="sidebar-workspace-row-${serverId}:"]`)).toHaveCount(1);
  await app.getByTestId("sidebar-hosts-trigger").click();
  await expect(hostStatus(app)).toContainText("Online relay");
  await app.keyboard.press("Escape");
  await expect(hostStatus(app)).toBeHidden();

  await submitMessage(app, THIRD_PROMPT);
  await expect(app.getByText(`Echo: ${THIRD_PROMPT}`, { exact: true })).toBeVisible({
    timeout: 60_000,
  });
});

test("signing out returns to the sign-in page and ends the browser session", async ({
  app,
  aitd,
  center,
}) => {
  const revoked = app.waitForRequest(
    (request) => request.method() === "POST" && request.url() === `${center.apiUrl}/v1/auth/logout`,
  );
  await app.getByTestId("sidebar-account").click();
  await app.getByTestId("sidebar-account-sign-out").click();

  await expect(app).toHaveURL(loginUrl(center.origin), { timeout: 30_000 });
  await revoked;
  expect(await savedToken(app)).toBeNull();
  // The client does not open again without a new sign-in.
  await app.goto(workspaceUrl);
  await expect(app).toHaveURL(loginUrl(center.origin), { timeout: 60_000 });
  // Signing out of the client does not revoke the machine authorization.
  const status = await aitd.status();
  expect(status.credentials_present).toBe(true);
  expect(status.runtime_process_alive).toBe(true);
  expect(status.runtime_snapshot?.phase).toBe("running");
});

test("signing in again restores the host and the workspace", async ({ app }) => {
  await signIn(app, ACCOUNT);

  // The host record and the last workspace were kept on this browser.
  await expect(app).toHaveURL(workspaceUrl, { timeout: 60_000 });
  await expect(app.getByTestId("sidebar-account-name")).toHaveText(ACCOUNT.name);
  await expect(app.locator(`[data-testid^="sidebar-workspace-row-${serverId}:"]`)).toHaveCount(1, {
    timeout: 60_000,
  });
  await expect(app.getByText(`Echo: ${THIRD_PROMPT}`, { exact: true })).toBeVisible({
    timeout: 60_000,
  });
});
