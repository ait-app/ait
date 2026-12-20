// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotChannel } from "@ait/protocol/bot/types";
import { GithubChannelForm } from "./github-channel-form";

const { botRequest, client, projects, uuid, features, pickKey } = vi.hoisted(() => ({
  botRequest: vi.fn(),
  client: { connected: true },
  projects: { current: [] as unknown[] },
  uuid: { next: 0 },
  features: { current: {} as Record<string, boolean> },
  pickKey: vi.fn(),
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) => features.current[feature] ?? false,
}));
vi.mock("./github-private-key", () => ({ pickGithubPrivateKey: pickKey }));

vi.mock("expo-crypto", () => ({
  randomUUID: () => {
    uuid.next += 1;
    return `0000000${uuid.next}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
  },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => (client.connected ? { botRequest } : null),
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({ projects: projects.current }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    label,
    value,
    options,
    onChange,
    disabled,
    testID,
  }: {
    label: string;
    value: string | null;
    options: { id: string; value: string; label: string }[];
    onChange: (value: string) => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <select
      aria-label={label}
      data-testid={testID}
      value={value ?? ""}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="" />
      {options.map((option) => (
        <option key={option.id} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children: React.ReactNode;
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ label, children }: { label: string; children: React.ReactNode }) => (
    <label>
      {label}
      {children}
    </label>
  ),
  FormTextInput: ({
    initialValue,
    onChangeText,
    editable,
    testID,
  }: {
    initialValue: string;
    onChangeText: (text: string) => void;
    editable: boolean;
    testID?: string;
  }) => (
    <input
      data-testid={testID}
      defaultValue={initialValue}
      disabled={!editable}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    testID,
  }: {
    value: boolean;
    onValueChange: (value: boolean) => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <input
      type="checkbox"
      data-testid={testID}
      checked={value}
      disabled={disabled}
      onChange={() => onValueChange(!value)}
    />
  ),
}));

const FIRST_REPOSITORY_KEY = "00000002-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const existingChannel: BotChannel = {
  id: "33333333-3333-4333-8333-333333333333",
  enabled: false,
  cursor: null,
  deleted: false,
  config: {
    kind: "github",
    appId: "42",
    privateKeyRef: "env:AIT_SERVER_CREDENTIAL_KEY",
    webhookSecretRef: "env:AIT_SERVER_CREDENTIAL_HOOK",
    installationId: "77",
    mention: "ait-review",
    statusLanguage: "zh-cn",
    repositories: [
      { fullName: "acme/api", projectId: "project-api", allowedSenders: ["alice", "bob"] },
      { fullName: "acme/web", projectId: "project-web", allowedSenders: ["carol"] },
    ],
  },
};

const onDone = vi.fn();
let queryClient: QueryClient;

function renderForm(
  props: Partial<React.ComponentProps<typeof GithubChannelForm>> = {},
): ReturnType<typeof render> {
  return render(
    <QueryClientProvider client={queryClient}>
      <GithubChannelForm
        serverId="host"
        workspaceId="workspace"
        interactive
        active
        onDone={onDone}
        {...props}
      />
    </QueryClientProvider>,
  );
}

function type(testID: string, value: string) {
  fireEvent.change(screen.getByTestId(testID), { target: { value } });
}

function allowedSendersInput(repositoryKey: string): HTMLInputElement {
  const inputs = screen.getByTestId(`github-repository-${repositoryKey}`).querySelectorAll("input");
  const input = inputs[inputs.length - 1];
  if (!input) throw new Error("allowed senders input not rendered");
  return input;
}

function fillValidDraft() {
  type("github-app-id", "42");
  type("github-installation-id", "77");
  type("github-mention", "@ait-review[bot]");
  type(`github-repository-name-${FIRST_REPOSITORY_KEY}`, "acme/api");
  fireEvent.change(allowedSendersInput(FIRST_REPOSITORY_KEY), {
    target: { value: "alice, bob" },
  });
}

function save() {
  fireEvent.click(screen.getByTestId("github-channel-save"));
}

beforeEach(() => {
  uuid.next = 0;
  features.current = {};
  pickKey.mockReset();
  client.connected = true;
  botRequest.mockReset();
  onDone.mockReset();
  projects.current = [
    {
      hosts: [
        {
          serverId: "host",
          projectId: "project-api",
          projectName: "api",
          projectCustomName: "Acme API",
          repoRoot: "/repos/api",
        },
        {
          serverId: "other-host",
          projectId: "project-elsewhere",
          projectName: "elsewhere",
          projectCustomName: null,
          repoRoot: "/repos/elsewhere",
        },
      ],
    },
    {
      hosts: [
        {
          serverId: "host",
          projectId: "project-web",
          projectName: "web",
          projectCustomName: null,
          repoRoot: "/repos/web",
        },
      ],
    },
  ];
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe("GithubChannelForm", () => {
  it("does not offer the super workspace project, which is not a repository", () => {
    projects.current = [
      {
        projectKey: "ait-super-workspace",
        hosts: [
          {
            serverId: "host",
            projectId: "project-super",
            projectName: "Super Workspaces",
            projectCustomName: null,
            repoRoot: "/data/worktrees/.super-workspaces",
          },
        ],
      },
      ...projects.current,
    ];

    renderForm();

    const project = screen.getByLabelText<HTMLSelectElement>("bots.githubChannel.project");
    expect(Array.from(project.options, (option) => option.textContent)).toEqual([
      "",
      "Acme API",
      "web",
    ]);
  });

  it("offers only this host's projects and preselects the first for a new repository", () => {
    renderForm();

    const project = screen.getByLabelText<HTMLSelectElement>("bots.githubChannel.project");
    expect(Array.from(project.options, (option) => option.textContent)).toEqual([
      "",
      "Acme API",
      "web",
    ]);
    expect(project.value).toBe("project-api");
    expect(screen.getByText("bots.githubChannel.add")).toBeTruthy();
    expect(screen.getByText("bots.githubChannel.webhookHint")).toBeTruthy();
    // A single repository binding cannot be removed.
    expect(screen.queryByText("bots.githubChannel.removeRepository")).toBeNull();
  });

  it("creates the channel with the normalized draft and shows the issued webhook", async () => {
    botRequest.mockResolvedValue({
      state: "created",
      url: "https://hooks.example/github/abc",
      secret: "whsec-1",
    });
    renderForm();
    fillValidDraft();
    fireEvent.change(screen.getByTestId("github-status-language"), {
      target: { value: "zh-cn" },
    });
    fireEvent.click(screen.getByTestId("github-channel-enabled"));
    save();

    await screen.findByTestId("github-channel-issued");
    expect(botRequest).toHaveBeenCalledWith("bot.channel.github.create.request", {
      workspaceId: "workspace",
      channelId: "00000001-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      enabled: false,
      config: {
        kind: "github",
        appId: "42",
        installationId: "77",
        mention: "ait-review",
        privateKeyRef: "env:AIT_SERVER_CREDENTIAL_GITHUB_APP_PRIVATE_KEY",
        webhookSecretRef: "env:AIT_SERVER_CREDENTIAL_STORED_00000001AAAA4AAA8AAAAAAAAAAAAAAA",
        statusLanguage: "zh-cn",
        repositories: [
          { fullName: "acme/api", projectId: "project-api", allowedSenders: ["alice", "bob"] },
        ],
      },
    });
    expect(screen.getByText("https://hooks.example/github/abc")).toBeTruthy();
    expect(screen.getByText("whsec-1")).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("common.actions.close"));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("reports the daemon's reason when the channel was not created", async () => {
    botRequest.mockResolvedValue({ state: "rejected", reason: "app is not installed" });
    renderForm();
    fillValidDraft();
    save();

    expect(await screen.findByText("app is not installed")).toBeTruthy();
    expect(screen.queryByTestId("github-channel-issued")).toBeNull();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("falls back to the disconnected message when a rejection carries no reason", async () => {
    botRequest.mockResolvedValue({ state: "created", url: "https://hooks.example/x" });
    renderForm();
    fillValidDraft();
    save();

    expect(await screen.findByText("bots.disconnected")).toBeTruthy();
    expect(screen.queryByTestId("github-channel-issued")).toBeNull();
  });

  it("refuses to save without a host connection", async () => {
    client.connected = false;
    renderForm();
    fillValidDraft();
    save();

    expect(await screen.findByText("bots.disconnected")).toBeTruthy();
    expect(botRequest).not.toHaveBeenCalled();
  });

  it.each([
    ["appId", () => type("github-app-id", "0")],
    ["installationId", () => type("github-installation-id", "abc")],
    ["mention", () => type("github-mention", "not a login")],
    ["privateKeyRef", () => type("github-private-key-ref", "plain-secret")],
    ["repository", () => type(`github-repository-name-${FIRST_REPOSITORY_KEY}`, "acme")],
    [
      "project",
      () =>
        fireEvent.change(screen.getByLabelText("bots.githubChannel.project"), {
          target: { value: "" },
        }),
    ],
    [
      "allowedSenders",
      () => fireEvent.change(allowedSendersInput(FIRST_REPOSITORY_KEY), { target: { value: "" } }),
    ],
  ])("shows the %s validation message once and sends nothing", async (error, breakDraft) => {
    renderForm();
    fillValidDraft();
    breakDraft();
    save();

    const messages = await screen.findAllByText(`bots.githubChannel.validation.${error}`);
    expect(messages).toHaveLength(1);
    expect(botRequest).not.toHaveBeenCalled();
  });

  it("rejects a second binding for the same repository, then saves once it is removed", async () => {
    botRequest.mockResolvedValue({ state: "created", url: "https://h/x", secret: "s" });
    renderForm();
    fillValidDraft();
    fireEvent.click(screen.getByTestId("github-repository-add"));
    const addedKey = "00000003-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    type(`github-repository-name-${addedKey}`, "Acme/API");
    fireEvent.change(allowedSendersInput(addedKey), { target: { value: "carol" } });
    save();

    expect(
      await screen.findByText("bots.githubChannel.validation.duplicateRepository"),
    ).toBeTruthy();
    expect(botRequest).not.toHaveBeenCalled();

    const removeButtons = screen.getAllByText("bots.githubChannel.removeRepository");
    expect(removeButtons).toHaveLength(2);
    fireEvent.click(removeButtons[1]!);
    expect(screen.queryByTestId(`github-repository-${addedKey}`)).toBeNull();
    save();

    await screen.findByTestId("github-channel-issued");
    expect(screen.queryByText("bots.githubChannel.validation.duplicateRepository")).toBeNull();
    expect(botRequest.mock.calls[0]?.[1].config.repositories).toEqual([
      { fullName: "acme/api", projectId: "project-api", allowedSenders: ["alice", "bob"] },
    ]);
  });

  it("updates an existing channel in place and closes without issuing a webhook", async () => {
    botRequest.mockResolvedValue({});
    renderForm({ channel: existingChannel });

    expect(screen.getByText("bots.githubChannel.edit")).toBeTruthy();
    expect(screen.getByText("bots.githubChannel.webhookIssuedHint")).toBeTruthy();
    expect(screen.getByTestId<HTMLInputElement>("github-app-id").value).toBe("42");
    expect(screen.getByTestId<HTMLInputElement>("github-channel-enabled").checked).toBe(false);

    const webKey = `${FIRST_REPOSITORY_KEY}-1`;
    type(`github-repository-name-${webKey}`, "acme/site");
    fireEvent.change(screen.getAllByLabelText("bots.githubChannel.project")[1]!, {
      target: { value: "project-api" },
    });
    fireEvent.click(screen.getByTestId("github-channel-enabled"));
    save();

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(botRequest).toHaveBeenCalledWith("bot.channel.update.request", {
      workspaceId: "workspace",
      channelId: existingChannel.id,
      enabled: true,
      config: {
        kind: "github",
        appId: "42",
        installationId: "77",
        mention: "ait-review",
        privateKeyRef: "env:AIT_SERVER_CREDENTIAL_KEY",
        webhookSecretRef: "env:AIT_SERVER_CREDENTIAL_HOOK",
        statusLanguage: "zh-cn",
        repositories: [
          { fullName: "acme/api", projectId: "project-api", allowedSenders: ["alice", "bob"] },
          { fullName: "acme/site", projectId: "project-api", allowedSenders: ["carol"] },
        ],
      },
    });
    expect(screen.queryByTestId("github-channel-issued")).toBeNull();
  });

  it("locks every control while the tab is inactive or read-only, but still allows cancel", () => {
    const view = renderForm({ active: false });
    expect(screen.getByTestId<HTMLInputElement>("github-app-id").disabled).toBe(true);
    expect(screen.getByTestId<HTMLButtonElement>("github-channel-save").disabled).toBe(true);
    expect(screen.getByTestId<HTMLButtonElement>("github-repository-add").disabled).toBe(true);
    expect(screen.getByTestId<HTMLInputElement>("github-channel-enabled").disabled).toBe(true);
    view.unmount();

    renderForm({ interactive: false });
    expect(screen.getByTestId<HTMLButtonElement>("github-channel-save").disabled).toBe(true);
    const cancel = screen.getByText<HTMLButtonElement>("common.actions.cancel");
    expect(cancel.disabled).toBe(false);
    fireEvent.click(cancel);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

const PEM =
  "-----BEGIN PRIVATE KEY-----\nMIIBVQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----";
// The test input is a single-line <input>, which drops newlines; spaces still separate the PEM.
const PASTED_PEM =
  "-----BEGIN PRIVATE KEY----- MIIBVQIBADANBgkqhkiG9w0BAQEFAASC -----END PRIVATE KEY-----";

describe("GithubChannelForm with GitHub App credential setup", () => {
  beforeEach(() => {
    features.current = { workspaceBotGithubCredentialSetup: true };
  });

  function fillAppDraft() {
    type("github-client-id", "Iv1.abc123");
    type("github-mention", "ait-review");
    type(`github-repository-name-${FIRST_REPOSITORY_KEY}`, "acme/api");
    fireEvent.change(allowedSendersInput(FIRST_REPOSITORY_KEY), { target: { value: "alice" } });
  }

  it("configures the app with an uploaded key and shows the issued webhook", async () => {
    pickKey.mockResolvedValue({ name: "app.pem", pem: PEM });
    botRequest.mockResolvedValue({
      state: "created",
      url: "https://hooks.example/github/app",
      secret: "whsec-app",
      channel: { config: { kind: "github", mention: "ait-app" } },
    });
    renderForm();
    expect(screen.queryByTestId("github-installation-id")).toBeNull();
    fillAppDraft();
    fireEvent.click(screen.getByTestId("github-private-key-upload"));
    expect(await screen.findByText("app.pem")).toBeTruthy();
    save();

    await screen.findByTestId("github-channel-issued");
    expect(botRequest).toHaveBeenCalledWith(
      "bot.channel.github.configure.request",
      expect.objectContaining({
        workspaceId: "workspace",
        editing: false,
        clientId: "Iv1.abc123",
        privateKey: PEM,
        mention: "ait-review",
      }),
    );
    expect(screen.getByText("whsec-app")).toBeTruthy();
    // The host's mention wins over the one typed into the form.
    expect(
      within(screen.getByTestId("github-channel-issued")).getByText(
        'bots.githubChannel.triggerMention {"mention":"ait-app"}',
      ),
    ).toBeTruthy();
  });

  it("falls back to the typed mention when the host returns no GitHub config", async () => {
    botRequest.mockResolvedValue({ state: "created", url: "https://h/app", secret: "s" });
    renderForm();
    fillAppDraft();
    fireEvent.click(screen.getByTestId("github-private-key-paste"));
    type("github-private-key-pem", PASTED_PEM);
    save();

    await screen.findByTestId("github-channel-issued");
    expect(botRequest.mock.calls[0]?.[1]).toMatchObject({ privateKey: PASTED_PEM });
    expect(
      within(screen.getByTestId("github-channel-issued")).getByText(
        'bots.githubChannel.triggerMention {"mention":"ait-review"}',
      ),
    ).toBeTruthy();
  });

  it("closes after updating an existing app channel", async () => {
    botRequest.mockResolvedValue({ state: "updated" });
    renderForm({ channel: existingChannel });
    save();

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(botRequest).toHaveBeenCalledWith(
      "bot.channel.github.configure.request",
      expect.objectContaining({ editing: true, clientId: "42" }),
    );
  });

  it("explains a failed setup with the host's reason or the disconnected message", async () => {
    botRequest.mockResolvedValueOnce({ state: "rejected", reason: "installationMissing" });
    renderForm({ channel: existingChannel });
    save();
    expect(
      await screen.findByText("bots.githubChannel.setupErrors.installationMissing"),
    ).toBeTruthy();

    botRequest.mockResolvedValueOnce({ state: "created" });
    save();
    expect(await screen.findByText("bots.disconnected")).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
  });

  it.each([
    ["clientId", () => type("github-client-id", "not valid!")],
    ["privateKey", () => undefined],
  ])("shows the %s validation message for a new app", async (error, breakDraft) => {
    renderForm();
    fillAppDraft();
    breakDraft();
    save();

    expect(await screen.findByText(`bots.githubChannel.validation.${error}`)).toBeTruthy();
    expect(botRequest).not.toHaveBeenCalled();
  });

  it("reports an unreadable key file and lets the user clear an uploaded key", async () => {
    pickKey.mockRejectedValueOnce(new Error("invalidPrivateKey"));
    renderForm();
    fireEvent.click(screen.getByTestId("github-private-key-upload"));
    expect(await screen.findByText("bots.githubChannel.validation.privateKey")).toBeTruthy();

    pickKey.mockResolvedValueOnce({ name: "app.pem", pem: PEM });
    fireEvent.click(screen.getByTestId("github-private-key-upload"));
    expect(await screen.findByText("app.pem")).toBeTruthy();
    expect(screen.queryByText("bots.githubChannel.validation.privateKey")).toBeNull();

    fireEvent.click(screen.getByText("bots.githubChannel.clearPrivateKey"));
    expect(screen.queryByText("app.pem")).toBeNull();
  });

  it("keeps no key when the picker is cancelled", async () => {
    pickKey.mockResolvedValueOnce(null);
    renderForm();
    fireEvent.click(screen.getByTestId("github-private-key-upload"));
    await waitFor(() =>
      expect(screen.getByTestId<HTMLButtonElement>("github-private-key-upload").disabled).toBe(
        false,
      ),
    );
    expect(screen.queryByText("bots.githubChannel.clearPrivateKey")).toBeNull();
  });

  it("clears a save error when the pasted key changes", async () => {
    renderForm();
    fillAppDraft();
    fireEvent.click(screen.getByTestId("github-private-key-paste"));
    save();
    expect(await screen.findByText("bots.githubChannel.validation.privateKey")).toBeTruthy();

    type("github-private-key-pem", PASTED_PEM);
    expect(screen.queryByText("bots.githubChannel.validation.privateKey")).toBeNull();
  });

  it("hides the mention field when the host discovers the app slug", () => {
    features.current = {
      workspaceBotGithubCredentialSetup: true,
      workspaceBotGithubSlugDiscovery: true,
    };
    renderForm();
    expect(screen.queryByTestId("github-mention")).toBeNull();
  });
});
