import { describe, expect, it } from "vitest";
import {
  buildGithubAppSetup,
  buildGithubChannelConfig,
  createGithubChannelDraft,
  type GithubChannelDraft,
} from "./github-channel-model";

function draft(overrides: Partial<GithubChannelDraft> = {}): GithubChannelDraft {
  return {
    channelId: "11111111-1111-4111-8111-111111111111",
    appId: "123456",
    installationId: "789012",
    mention: "ait-review",
    privateKeyRef: "env:AIT_SERVER_CREDENTIAL_GITHUB_APP_PRIVATE_KEY",
    webhookSecretRef: "env:AIT_SERVER_CREDENTIAL_GITHUB_WEBHOOK_SECRET",
    enabled: true,
    statusLanguage: "en",
    repositories: [
      {
        key: "one",
        fullName: "example/backend",
        projectId: "project-backend",
        allowedSenders: "maintainer, release-manager",
      },
    ],
    ...overrides,
  };
}

describe("GitHub Channel form model", () => {
  it("creates with Client ID and PEM while the Host discovers the installation", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nQUJD\n-----END RSA PRIVATE KEY-----";
    const form = draft({ appId: "Iv23example", installationId: "", mention: "" });
    const result = buildGithubAppSetup(form, pem, false, true);
    expect(result.config).toMatchObject({ clientId: "Iv23example", privateKey: pem });
    expect(result.config).not.toHaveProperty("installationId");
    expect(result.config).not.toHaveProperty("mention");
    expect(buildGithubAppSetup(form, pem, false).error).toBe("mention");
    expect(result.config).not.toHaveProperty("privateKeyRef");
    expect(buildGithubAppSetup(form, "", false).error).toBe("privateKey");
    expect(buildGithubAppSetup(form, "not a PEM", false).error).toBe("privateKey");
    expect(buildGithubAppSetup(draft(), pem, false).error).toBe("clientId");
  });

  it("keeps the existing key and numeric issuer when editing a legacy channel", () => {
    const result = buildGithubAppSetup(draft({ mention: "@renamed-app[bot]" }), "", true);
    expect(result.config).toMatchObject({ clientId: "123456", mention: "renamed-app" });
    expect(result.config).not.toHaveProperty("privateKey");
  });

  it("normalizes a bot mention and sender list", () => {
    const result = buildGithubChannelConfig(draft({ mention: "@ait-review[bot]" }));
    expect(result).toEqual({
      error: null,
      config: expect.objectContaining({
        mention: "ait-review",
        repositories: [
          expect.objectContaining({
            allowedSenders: ["maintainer", "release-manager"],
          }),
        ],
      }),
    });
  });

  it("rejects duplicate repositories ignoring case", () => {
    const result = buildGithubChannelConfig(
      draft({
        repositories: [
          draft().repositories[0],
          {
            ...draft().repositories[0],
            key: "two",
            fullName: "Example/Backend",
          },
        ],
      }),
    );
    expect(result).toEqual({ config: null, error: "duplicateRepository" });
  });

  it("accepts only private-key credential references, never key values", () => {
    const result = buildGithubChannelConfig(draft({ privateKeyRef: "actual-secret" }));
    expect(result).toEqual({ config: null, error: "privateKeyRef" });
  });

  it("sends the status comment language only when it is not the default", () => {
    const english = buildGithubChannelConfig(draft());
    expect(english.config).not.toHaveProperty("statusLanguage");
    const chinese = buildGithubChannelConfig(draft({ statusLanguage: "zh-cn" }));
    expect(chinese.config).toMatchObject({ statusLanguage: "zh-cn" });
    const reopened = createGithubChannelDraft({
      channelId: "11111111-1111-4111-8111-111111111111",
      repositoryKey: "key",
      channel: {
        id: "11111111-1111-4111-8111-111111111111",
        enabled: true,
        cursor: null,
        deleted: false,
        config: chinese.config!,
      },
    });
    expect(reopened.statusLanguage).toBe("zh-cn");
  });
});
