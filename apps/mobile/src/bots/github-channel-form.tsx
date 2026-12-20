import React, { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { randomUUID } from "expo-crypto";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { BotChannel } from "@ait/protocol/bot/types";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { useProjects } from "@/hooks/use-projects";
import { isSuperWorkspaceProject } from "@/projects/workspace-structure";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import {
  buildGithubAppSetup,
  buildGithubChannelConfig,
  GITHUB_PRIVATE_KEY_BYTES,
  createGithubChannelDraft,
  type GithubChannelDraft,
  type GithubDraftError,
  type GithubRepositoryDraft,
  type GithubStatusLanguage,
} from "./github-channel-model";
import { pickGithubPrivateKey } from "./github-private-key";
import { botStyles as styles } from "./styles";

interface ProjectOption {
  id: string;
  value: string;
  label: string;
  description: string;
}

function validationMessage(t: ReturnType<typeof useTranslation>["t"], error: GithubDraftError) {
  switch (error) {
    case "clientId":
      return t("bots.githubChannel.validation.clientId");
    case "privateKey":
      return t("bots.githubChannel.validation.privateKey");
    case "appId":
      return t("bots.githubChannel.validation.appId");
    case "installationId":
      return t("bots.githubChannel.validation.installationId");
    case "mention":
      return t("bots.githubChannel.validation.mention");
    case "privateKeyRef":
      return t("bots.githubChannel.validation.privateKeyRef");
    case "repositories":
      return t("bots.githubChannel.validation.repositories");
    case "repository":
      return t("bots.githubChannel.validation.repository");
    case "duplicateRepository":
      return t("bots.githubChannel.validation.duplicateRepository");
    case "project":
      return t("bots.githubChannel.validation.project");
    case "allowedSenders":
      return t("bots.githubChannel.validation.allowedSenders");
  }
}

function RepositoryEditor({
  repository,
  projects,
  disabled,
  removable,
  onChange,
  onRemove,
}: {
  repository: GithubRepositoryDraft;
  projects: ProjectOption[];
  disabled: boolean;
  removable: boolean;
  onChange: (repository: GithubRepositoryDraft) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const selected = projects.find((project) => project.value === repository.projectId);
  return (
    <View style={styles.subcard} testID={`github-repository-${repository.key}`}>
      <View style={styles.sectionHeader}>
        <Text style={styles.subtitle}>{t("bots.githubChannel.repositoryBinding")}</Text>
        {removable ? (
          <Button variant="ghost" size="sm" disabled={disabled} onPress={onRemove}>
            {t("bots.githubChannel.removeRepository")}
          </Button>
        ) : null}
      </View>
      <Field label={t("bots.githubChannel.repository")}>
        <FormTextInput
          initialValue={repository.fullName}
          onChangeText={(fullName) => onChange({ ...repository, fullName })}
          editable={!disabled}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="owner/repository"
          testID={`github-repository-name-${repository.key}`}
        />
      </Field>
      <SelectField
        label={t("bots.githubChannel.project")}
        value={repository.projectId || null}
        selectedDisplay={
          selected
            ? {
                label: selected.label,
                description: selected.description,
              }
            : null
        }
        options={projects}
        onChange={(projectId) => onChange({ ...repository, projectId })}
        placeholder={t("bots.githubChannel.selectProject")}
        emptyText={t("bots.githubChannel.noProjects")}
        searchable
        disabled={disabled}
      />
      <Field
        label={t("bots.githubChannel.allowedSenders")}
        hint={t("bots.githubChannel.allowedSendersHint")}
      >
        <FormTextInput
          initialValue={repository.allowedSenders}
          onChangeText={(allowedSenders) => onChange({ ...repository, allowedSenders })}
          editable={!disabled}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="maintainer, release-manager"
        />
      </Field>
    </View>
  );
}

export function GithubChannelForm({
  serverId,
  workspaceId,
  channel,
  interactive,
  active,
  onDone,
}: {
  serverId: string;
  workspaceId: string;
  channel?: BotChannel;
  interactive: boolean;
  active: boolean;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const canImportKey = useHostFeature(serverId, "workspaceBotGithubCredentialSetup");
  const discoverMention = useHostFeature(serverId, "workspaceBotGithubSlugDiscovery") && !channel;
  const [keyMode, setKeyMode] = useState<"upload" | "paste">("upload");
  const [uploadedKey, setUploadedKey] = useState<{ name: string; pem: string } | null>(null);
  const [pastedKey, setPastedKey] = useState("");
  const [picking, setPicking] = useState(false);
  const projectDirectory = useProjects({ enabled: interactive });
  const projects = useMemo<ProjectOption[]>(
    () =>
      projectDirectory.projects
        .filter((project) => !isSuperWorkspaceProject(project))
        .flatMap((project) =>
          project.hosts
            .filter((host) => host.serverId === serverId)
            .map((host) => ({
              id: host.projectId,
              value: host.projectId,
              label: host.projectCustomName || host.projectName,
              description: host.repoRoot,
            })),
        ),
    [projectDirectory.projects, serverId],
  );
  const [draft, setDraft] = useState<GithubChannelDraft>(() =>
    createGithubChannelDraft({
      channelId: randomUUID(),
      channel,
      repositoryKey: randomUUID(),
      defaultProjectId: projects[0]?.value,
    }),
  );
  const [validationError, setValidationError] = useState<string | null>(null);
  const [issued, setIssued] = useState<{
    url: string;
    secret: string;
    mention?: string;
  } | null>(null);
  const save = useMutation({
    mutationFn: async () => {
      if (!client) throw new Error(t("bots.disconnected"));
      const result = canImportKey
        ? buildGithubAppSetup(
            draft,
            keyMode === "upload" ? (uploadedKey?.pem ?? "") : pastedKey,
            !!channel,
            discoverMention,
          )
        : buildGithubChannelConfig(draft);
      if (result.error) {
        const message = validationMessage(t, result.error);
        setValidationError(message);
        throw new Error(message);
      }
      setValidationError(null);
      if ("clientId" in result.config) {
        const configured = await client.botRequest("bot.channel.github.configure.request", {
          workspaceId,
          channelId: draft.channelId,
          editing: !!channel,
          enabled: draft.enabled,
          ...result.config,
        });
        if (configured.state === "updated") return;
        if (configured.state === "created" && configured.url && configured.secret) {
          const config = configured.channel?.config;
          return {
            url: configured.url,
            secret: configured.secret,
            mention: config?.kind === "github" ? config.mention : result.config.mention,
          };
        }
        throw new Error(
          configured.reason
            ? t(`bots.githubChannel.setupErrors.${configured.reason}`)
            : t("bots.disconnected"),
        );
      }
      if (channel) {
        await client.botRequest("bot.channel.update.request", {
          workspaceId,
          channelId: channel.id,
          config: result.config,
          enabled: draft.enabled,
        });
      } else {
        const created = await client.botRequest("bot.channel.github.create.request", {
          workspaceId,
          channelId: draft.channelId,
          config: result.config,
          enabled: draft.enabled,
        });
        if (created.state !== "created" || !created.url || !created.secret) {
          throw new Error(created.reason ?? t("bots.disconnected"));
        }
        return { url: created.url, secret: created.secret, mention: result.config.mention };
      }
    },
    onSuccess: (endpoint) => {
      setUploadedKey(null);
      setPastedKey("");
      if (endpoint) setIssued(endpoint);
      else onDone();
    },
  });
  const disabled = save.isPending || picking || !interactive || !active;
  function clearError() {
    setValidationError(null);
    if (save.isError) save.reset();
  }
  async function uploadKey() {
    setPicking(true);
    clearError();
    try {
      const key = await pickGithubPrivateKey();
      if (key) setUploadedKey(key);
    } catch {
      setValidationError(t("bots.githubChannel.validation.privateKey"));
    } finally {
      setPicking(false);
    }
  }
  const languageLabel = (language: GithubStatusLanguage) =>
    t(`bots.githubChannel.statusLanguageNames.${language}`);
  const updateRepository = (key: string, repository: GithubRepositoryDraft) =>
    setDraft((current) => ({
      ...current,
      repositories: current.repositories.map((item) => (item.key === key ? repository : item)),
    }));
  if (issued) {
    return (
      <View style={styles.card} testID="github-channel-issued">
        <Text style={styles.subtitle}>{t("bots.githubChannel.webhookUrl")}</Text>
        <Text style={styles.codeText} selectable>
          {issued.url}
        </Text>
        <Text style={styles.subtitle}>{t("bots.githubChannel.webhookSecretRef")}</Text>
        <Text style={styles.codeText} selectable>
          {issued.secret}
        </Text>
        <Text style={styles.hint}>{t("bots.githubChannel.webhookCopyHint")}</Text>
        {issued.mention ? (
          <Text style={styles.hint}>
            {t("bots.githubChannel.triggerMention", { mention: issued.mention })}
          </Text>
        ) : null}
        <Button onPress={onDone}>{t("common.actions.close")}</Button>
      </View>
    );
  }
  return (
    <View style={styles.card} testID="github-channel-form">
      <Text style={styles.subtitle}>
        {channel ? t("bots.githubChannel.edit") : t("bots.githubChannel.add")}
      </Text>
      <Text style={styles.hint}>{t("bots.githubChannel.hint")}</Text>
      <Field
        label={t(canImportKey ? "bots.githubChannel.clientId" : "bots.githubChannel.appId")}
        hint={canImportKey ? t("bots.githubChannel.clientIdHint") : undefined}
      >
        <FormTextInput
          initialValue={draft.appId}
          onChangeText={(appId) => {
            clearError();
            setDraft((current) => ({ ...current, appId }));
          }}
          editable={!disabled}
          keyboardType={canImportKey ? "default" : "number-pad"}
          autoCapitalize="none"
          autoCorrect={false}
          testID={canImportKey ? "github-client-id" : "github-app-id"}
        />
      </Field>
      {!canImportKey ? (
        <Field label={t("bots.githubChannel.installationId")}>
          <FormTextInput
            initialValue={draft.installationId}
            onChangeText={(installationId) =>
              setDraft((current) => ({ ...current, installationId }))
            }
            editable={!disabled}
            keyboardType="number-pad"
            testID="github-installation-id"
          />
        </Field>
      ) : null}
      {!discoverMention ? (
        <Field label={t("bots.githubChannel.mention")} hint={t("bots.githubChannel.mentionHint")}>
          <FormTextInput
            initialValue={draft.mention}
            onChangeText={(mention) => {
              clearError();
              setDraft((current) => ({ ...current, mention }));
            }}
            editable={!disabled}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="ait-review"
            testID="github-mention"
          />
        </Field>
      ) : null}
      <SelectField<GithubStatusLanguage>
        label={t("bots.githubChannel.statusLanguage")}
        hint={t("bots.githubChannel.statusLanguageHint")}
        value={draft.statusLanguage}
        selectedDisplay={{ label: languageLabel(draft.statusLanguage) }}
        options={(["en", "zh-cn"] as const).map((language) => ({
          id: language,
          value: language,
          label: languageLabel(language),
        }))}
        onChange={(statusLanguage) => setDraft((current) => ({ ...current, statusLanguage }))}
        placeholder={t("bots.githubChannel.statusLanguage")}
        emptyText={t("bots.githubChannel.statusLanguage")}
        disabled={disabled}
        testID="github-status-language"
      />
      {canImportKey ? (
        <Field
          label={t("bots.githubChannel.privateKey")}
          hint={t(
            channel
              ? "bots.githubChannel.keepPrivateKeyHint"
              : "bots.githubChannel.importPrivateKeyHint",
          )}
        >
          <View style={styles.row}>
            <Button
              variant={keyMode === "upload" ? "default" : "outline"}
              disabled={disabled}
              onPress={() => {
                setKeyMode("upload");
                void uploadKey();
              }}
              testID="github-private-key-upload"
            >
              {t("bots.githubChannel.uploadPrivateKey")}
            </Button>
            <Button
              variant={keyMode === "paste" ? "default" : "outline"}
              disabled={disabled}
              onPress={() => {
                clearError();
                setKeyMode("paste");
              }}
              testID="github-private-key-paste"
            >
              {t("bots.githubChannel.pastePrivateKey")}
            </Button>
          </View>
          {keyMode === "paste" ? (
            <FormTextInput
              initialValue={pastedKey}
              onChangeText={(pem) => {
                clearError();
                setPastedKey(pem);
              }}
              editable={!disabled}
              multiline
              maxLength={GITHUB_PRIVATE_KEY_BYTES}
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect={false}
              spellCheck={false}
              style={styles.multiline}
              placeholder="-----BEGIN RSA PRIVATE KEY-----"
              testID="github-private-key-pem"
            />
          ) : uploadedKey ? (
            <View style={styles.row}>
              <Text style={styles.text}>{uploadedKey.name}</Text>
              <Button
                variant="ghost"
                size="sm"
                disabled={disabled}
                onPress={() => {
                  clearError();
                  setUploadedKey(null);
                }}
              >
                {t("bots.githubChannel.clearPrivateKey")}
              </Button>
            </View>
          ) : null}
        </Field>
      ) : (
        <Field
          label={t("bots.githubChannel.privateKeyRef")}
          hint={t("bots.githubChannel.privateKeyHint")}
        >
          <FormTextInput
            initialValue={draft.privateKeyRef}
            onChangeText={(privateKeyRef) => setDraft((current) => ({ ...current, privateKeyRef }))}
            editable={!disabled}
            autoCapitalize="none"
            autoCorrect={false}
            testID="github-private-key-ref"
          />
        </Field>
      )}
      <View style={styles.subcard}>
        <Text style={styles.subtitle}>{t("bots.githubChannel.webhookUrl")}</Text>
        <Text style={styles.hint}>
          {channel
            ? t("bots.githubChannel.webhookIssuedHint")
            : t("bots.githubChannel.webhookHint")}
        </Text>
      </View>
      <View style={styles.sectionHeader}>
        <Text style={styles.subtitle}>{t("bots.githubChannel.repositories")}</Text>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || draft.repositories.length >= 100}
          onPress={() =>
            setDraft((current) => ({
              ...current,
              repositories: [
                ...current.repositories,
                {
                  key: randomUUID(),
                  fullName: "",
                  projectId: projects[0]?.value ?? "",
                  allowedSenders: "",
                },
              ],
            }))
          }
          testID="github-repository-add"
        >
          {t("bots.githubChannel.addRepository")}
        </Button>
      </View>
      {draft.repositories.map((repository) => (
        <RepositoryEditor
          key={repository.key}
          repository={repository}
          projects={projects}
          disabled={disabled}
          removable={draft.repositories.length > 1}
          onChange={(updated) => updateRepository(repository.key, updated)}
          onRemove={() =>
            setDraft((current) => ({
              ...current,
              repositories: current.repositories.filter((item) => item.key !== repository.key),
            }))
          }
        />
      ))}
      <View style={styles.subcard}>
        <Text style={styles.subtitle}>{t("bots.githubChannel.triggers")}</Text>
        <Text style={styles.text}>
          ✓{" "}
          {discoverMention && !draft.mention
            ? t("bots.githubChannel.triggerMentionDiscovered")
            : t("bots.githubChannel.triggerMention", {
                mention: discoverMention ? draft.mention : "bot",
              })}
        </Text>
        <Text style={styles.text}>✓ {t("bots.githubChannel.triggerAssignee")}</Text>
      </View>
      <View style={styles.row}>
        <Text style={styles.text}>{t("bots.channelEnabled")}</Text>
        <Switch
          value={draft.enabled}
          onValueChange={(enabled) => setDraft((current) => ({ ...current, enabled }))}
          disabled={disabled}
          testID="github-channel-enabled"
        />
      </View>
      {validationError ? <Text style={styles.error}>{validationError}</Text> : null}
      {save.error && save.error.message !== validationError ? (
        <Text style={styles.error}>{save.error.message}</Text>
      ) : null}
      <View style={styles.row}>
        <Button disabled={disabled} onPress={() => save.mutate()} testID="github-channel-save">
          {t("bots.save")}
        </Button>
        <Button variant="outline" disabled={save.isPending} onPress={onDone}>
          {t("common.actions.cancel")}
        </Button>
      </View>
    </View>
  );
}
