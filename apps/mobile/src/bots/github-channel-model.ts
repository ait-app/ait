import type { BotChannel, BotChannelConfig } from "@ait/protocol/bot/types";

export interface GithubRepositoryDraft {
  key: string;
  fullName: string;
  projectId: string;
  allowedSenders: string;
}

export interface GithubChannelDraft {
  channelId: string;
  appId: string;
  installationId: string;
  mention: string;
  privateKeyRef: string;
  webhookSecretRef: string;
  enabled: boolean;
  statusLanguage: GithubStatusLanguage;
  repositories: GithubRepositoryDraft[];
}

export type GithubStatusLanguage = "en" | "zh-cn";

export type GithubChannelConfig = Extract<BotChannelConfig, { kind: "github" }>;

export type GithubDraftError =
  | "appId"
  | "clientId"
  | "privateKey"
  | "installationId"
  | "mention"
  | "privateKeyRef"
  | "repositories"
  | "repository"
  | "project"
  | "allowedSenders"
  | "duplicateRepository";

export type GithubDraftResult =
  | { config: GithubChannelConfig; error: null }
  | { config: null; error: GithubDraftError };

export const GITHUB_PRIVATE_KEY_BYTES = 16 * 1024;

const CLIENT_ID = /^(?=.*[A-Za-z])[A-Za-z0-9._-]{1,128}$/;
const NUMERIC_ID = /^[1-9][0-9]{0,31}$/;
const LOGIN = /^[A-Za-z0-9-]{1,100}$/;
const REPOSITORY_PART = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/;
const CREDENTIAL_REFERENCE = /^env:AIT_SERVER_CREDENTIAL_[A-Z0-9_]{1,96}$/;

function parseSenders(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((sender) => sender.trim())
    .filter(Boolean);
}

export function createGithubChannelDraft(input: {
  channelId: string;
  channel?: BotChannel;
  repositoryKey: string;
  defaultProjectId?: string;
}): GithubChannelDraft {
  const config = input.channel?.config.kind === "github" ? input.channel.config : null;
  return {
    channelId: input.channel?.id ?? input.channelId,
    appId: config?.appId ?? "",
    installationId: config?.installationId ?? "",
    mention: config?.mention ?? "",
    privateKeyRef: config?.privateKeyRef ?? "env:AIT_SERVER_CREDENTIAL_GITHUB_APP_PRIVATE_KEY",
    webhookSecretRef:
      config?.webhookSecretRef ??
      `env:AIT_SERVER_CREDENTIAL_STORED_${input.channelId.replaceAll("-", "").toUpperCase()}`,
    enabled: input.channel?.enabled ?? true,
    statusLanguage: config?.statusLanguage ?? "en",
    repositories: config
      ? config.repositories.map((repository, index) => ({
          key: `${input.repositoryKey}-${index}`,
          fullName: repository.fullName,
          projectId: repository.projectId,
          allowedSenders: repository.allowedSenders.join(", "),
        }))
      : [
          {
            key: input.repositoryKey,
            fullName: "",
            projectId: input.defaultProjectId ?? "",
            allowedSenders: "",
          },
        ],
  };
}

export function buildGithubChannelConfig(draft: GithubChannelDraft): GithubDraftResult {
  const appId = draft.appId.trim();
  if (!NUMERIC_ID.test(appId)) return { config: null, error: "appId" };
  const installationId = draft.installationId.trim();
  if (!NUMERIC_ID.test(installationId)) return { config: null, error: "installationId" };
  const privateKeyRef = draft.privateKeyRef.trim();
  if (!CREDENTIAL_REFERENCE.test(privateKeyRef)) return { config: null, error: "privateKeyRef" };
  const webhookSecretRef = draft.webhookSecretRef.trim();
  const mention = normalizeMention(draft.mention);
  if (!mention) return { config: null, error: "mention" };
  const settings = githubSettings(draft);
  if (!settings.config) return settings;
  return {
    error: null,
    config: {
      kind: "github",
      appId,
      privateKeyRef,
      webhookSecretRef,
      installationId,
      mention,
      ...settings.config,
    },
  };
}

type GithubSettings = Pick<GithubChannelConfig, "repositories" | "statusLanguage">;
type Validation<T> = { config: T; error: null } | { config: null; error: GithubDraftError };

function normalizeMention(input: string): string | null {
  const mention = input
    .trim()
    .replace(/^@/, "")
    .replace(/\[bot\]$/i, "");
  return LOGIN.test(mention) ? mention : null;
}

function githubSettings(draft: GithubChannelDraft): Validation<GithubSettings> {
  if (!draft.repositories.length || draft.repositories.length > 100)
    return { config: null, error: "repositories" };

  const names = new Set<string>();
  const repositories: GithubChannelConfig["repositories"] = [];
  for (const repository of draft.repositories) {
    const fullName = repository.fullName.trim();
    const parts = fullName.split("/");
    if (parts.length !== 2 || !parts.every((part) => REPOSITORY_PART.test(part)))
      return { config: null, error: "repository" };
    const normalizedName = fullName.toLowerCase();
    if (names.has(normalizedName)) return { config: null, error: "duplicateRepository" };
    names.add(normalizedName);
    const projectId = repository.projectId.trim();
    if (!projectId) return { config: null, error: "project" };
    const allowedSenders = parseSenders(repository.allowedSenders);
    if (
      !allowedSenders.length ||
      allowedSenders.length > 256 ||
      !allowedSenders.every((sender) => LOGIN.test(sender))
    )
      return { config: null, error: "allowedSenders" };
    repositories.push({ fullName, projectId, allowedSenders });
  }

  return {
    config: {
      repositories,
      ...(draft.statusLanguage === "zh-cn" ? { statusLanguage: "zh-cn" as const } : {}),
    },
    error: null,
  };
}

export function validGithubPrivateKey(value: string): boolean {
  if (value.length > GITHUB_PRIVATE_KEY_BYTES) return false;
  return /^-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----\s+[A-Za-z0-9+/=\r\n]+\s+-----END \1-----$/.test(
    value.trim(),
  );
}

export function buildGithubAppSetup(
  draft: GithubChannelDraft,
  pem: string,
  editing: boolean,
  discoverMention = false,
): Validation<GithubSettings & { clientId: string; privateKey?: string; mention?: string }> {
  const clientId = draft.appId.trim();
  if (!CLIENT_ID.test(clientId) && !(editing && NUMERIC_ID.test(clientId))) {
    return { config: null, error: "clientId" };
  }
  const privateKey = pem.trim();
  if ((privateKey || !editing) && !validGithubPrivateKey(privateKey)) {
    return { config: null, error: "privateKey" };
  }
  const mention = discoverMention ? null : normalizeMention(draft.mention);
  if (!discoverMention && !mention) return { config: null, error: "mention" };
  const settings = githubSettings(draft);
  if (!settings.config) return settings;
  return {
    config: {
      ...settings.config,
      clientId,
      ...(privateKey ? { privateKey } : {}),
      ...(mention ? { mention } : {}),
    },
    error: null,
  };
}
