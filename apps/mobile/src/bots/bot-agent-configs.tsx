import React, { useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import type { AgentFeature, ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import {
  BotAgentConfigSchema,
  type BotAgentConfig,
  type BotPermissions,
} from "@ait/protocol/bot/types";
import {
  formatAgentFeatureLabel,
  formatAgentModeLabel,
  formatThinkingOptionLabel,
} from "@/agent-controls/labels";
import { SettingsRow } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { BotSelect } from "./bot-select";
import { botStyles as styles } from "./styles";

export interface AgentHost {
  serverId: string;
  cwd: string;
}

interface AgentListProps {
  host: AgentHost;
  providers: ProviderSnapshotEntry[];
  value: BotPermissions;
  onChange: (configs: BotAgentConfig[]) => void;
  onEditing?: (editing: boolean) => void;
  disabled: boolean;
  unattended: (provider: string, mode: string) => boolean;
}

const EMPTY: BotAgentConfig = {
  provider: "",
  model: "",
  modeId: "",
  thinkingOptionId: null,
  featureValues: {},
};

/** Provider feature order can change between discovery and a saved profile. */
function identity(config: BotAgentConfig): string {
  return JSON.stringify([
    config.provider,
    config.model,
    config.modeId,
    config.thinkingOptionId,
    Object.entries(config.featureValues).sort(([a], [b]) => a.localeCompare(b)),
  ]);
}

function featureSettings(features: AgentFeature[], edits: BotAgentConfig["featureValues"]) {
  const values: BotAgentConfig["featureValues"] = {};
  for (const feature of features) {
    const value = edits[feature.id] ?? feature.value;
    if (feature.type === "toggle" && typeof value === "boolean") values[feature.id] = value;
    if (
      feature.type === "select" &&
      typeof value === "string" &&
      feature.options.some((option) => option.id === value)
    ) {
      values[feature.id] = value;
    }
  }
  return values;
}

/** A partial edit stays local until all the settings for this exact selection have loaded. */
function AgentEditor({
  host,
  providers,
  disabled,
  unattended,
  initial,
  others,
  onSave,
  onCancel,
}: Pick<AgentListProps, "host" | "providers" | "disabled" | "unattended"> & {
  initial: BotAgentConfig | undefined;
  others: BotAgentConfig[];
  onSave: (config: BotAgentConfig) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(host.serverId);
  const [draft, setDraft] = useState(initial ?? EMPTY);
  const { provider, model, modeId, thinkingOptionId } = draft;
  const entry = providers.find((item) => item.provider === provider);
  const models = (entry?.models ?? []).filter((item) => item.isSelectable !== false);
  const selected = models.find((item) => item.id === model);
  const modes = entry?.modes ?? [];
  const thinking = selected?.thinkingOptions ?? [];
  const ready = Boolean(
    selected &&
    modes.some((mode) => mode.id === modeId) &&
    (thinking.length
      ? thinking.some((option) => option.id === thinkingOptionId)
      : thinkingOptionId === null),
  );
  const request = {
    provider,
    cwd: host.cwd,
    model,
    modeId,
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
  };
  const query = useQuery({
    queryKey: ["botAgentFeatures", host.serverId, request],
    enabled: ready && !disabled && Boolean(client),
    retry: false,
    queryFn: async () => {
      if (!client) throw new Error(t("bots.disconnected"));
      const response = await client.listProviderFeatures(request);
      if (response.error) throw new Error(response.error);
      return response.features ?? [];
    },
  });
  const features = ready ? (query.data ?? []) : [];
  const values = featureSettings(features, draft.featureValues);
  const config = { ...draft, featureValues: values };
  const duplicate = others.some((other) => identity(other) === identity(config));
  const canSave =
    ready &&
    client &&
    query.isSuccess &&
    !query.isFetching &&
    features.every((feature) => Object.hasOwn(values, feature.id)) &&
    !duplicate &&
    BotAgentConfigSchema.safeParse(config).success;
  const changeFeature = (id: string, value: boolean | string) => {
    setDraft({ ...draft, featureValues: { ...draft.featureValues, [id]: value } });
  };
  const selection = { disabled, placeholder: t("common.actions.select") };
  return (
    <View style={styles.subcard} testID="bot-agent-editor">
      <BotSelect
        {...selection}
        label={t("bots.provider")}
        value={provider}
        options={providers.map((item) => ({
          id: item.provider,
          label: item.label || item.provider,
        }))}
        onChange={(next) => setDraft({ ...EMPTY, provider: next })}
        testID="bot-agent-provider"
      />
      {entry ? (
        <BotSelect
          {...selection}
          label={t("bots.model")}
          value={model}
          options={models.map((item) => ({
            id: item.id,
            label: item.label && item.label !== item.id ? item.label + " · " + item.id : item.id,
          }))}
          onChange={(next) => setDraft({ ...EMPTY, provider, model: next })}
          testID="bot-agent-model"
        />
      ) : null}
      {entry && (!models.length || !modes.length) ? (
        <Text style={styles.warning}>{t("bots.agentUnavailable")}</Text>
      ) : null}
      {selected && thinking.length ? (
        <BotSelect
          {...selection}
          label={t("bots.thinking")}
          value={thinkingOptionId ?? ""}
          options={thinking.map((option) => ({
            id: option.id,
            label: formatThinkingOptionLabel(option, t),
          }))}
          onChange={(next) => setDraft({ ...draft, thinkingOptionId: next, featureValues: {} })}
          testID="bot-agent-thinking"
        />
      ) : null}
      {selected && modes.length ? (
        <BotSelect
          {...selection}
          label={t("bots.mode")}
          value={modeId}
          options={modes.map((mode) => ({
            id: mode.id,
            label: formatAgentModeLabel(mode, t),
            description: mode.description,
          }))}
          onChange={(next) => setDraft({ ...draft, modeId: next, featureValues: {} })}
          testID="bot-agent-mode"
        />
      ) : null}
      {unattended(provider, modeId) ? (
        <Text style={styles.warning}>{t("bots.unattendedModeHint")}</Text>
      ) : null}
      {ready && query.isFetching ? (
        <Text style={styles.hint}>{t("common.states.loading")}</Text>
      ) : null}
      {ready && query.error ? (
        <>
          <Text style={styles.error} accessibilityRole="alert">
            {query.error.message}
          </Text>
          <Button disabled={disabled} onPress={() => void query.refetch()}>
            {t("common.actions.retry")}
          </Button>
        </>
      ) : null}
      {features.map((feature) => {
        const label = formatAgentFeatureLabel(feature, t);
        const testID = "bot-agent-feature-" + feature.id;
        const value = values[feature.id];
        return feature.type === "toggle" ? (
          <SettingsRow key={feature.id} label={label} hint={feature.description}>
            <Switch
              value={value === true}
              onValueChange={(next) => changeFeature(feature.id, next)}
              disabled={disabled}
              accessibilityLabel={label}
              testID={testID}
            />
          </SettingsRow>
        ) : (
          <BotSelect
            key={feature.id}
            {...selection}
            label={label}
            value={typeof value === "string" ? value : ""}
            options={feature.options}
            onChange={(next) => changeFeature(feature.id, next)}
            testID={testID}
          />
        );
      })}
      {duplicate ? <Text style={styles.warning}>{t("bots.agentDuplicate")}</Text> : null}
      <View style={styles.row}>
        <Button
          variant="default"
          disabled={disabled || !canSave}
          onPress={() => onSave(config)}
          testID="bot-agent-save"
        >
          {initial ? t("common.actions.save") : t("bots.agentAdd")}
        </Button>
        <Button variant="ghost" onPress={onCancel} testID="bot-agent-cancel">
          {t("common.actions.cancel")}
        </Button>
      </View>
    </View>
  );
}

export function BotAgentConfigs(props: AgentListProps) {
  const { t } = useTranslation();
  const { value, onChange, onEditing, providers, disabled, unattended } = props;
  const configs = value.agentConfigs ?? [];
  const legacy = Object.entries(value.modes);
  const [editing, setEditing] = useState<string | null>(null);
  const edit = (key: string | null) => {
    setEditing(key);
    onEditing?.(key !== null);
  };
  const initial = configs.find((entry) => identity(entry) === editing);
  const busy = disabled || editing !== null;
  return (
    <View style={styles.section} testID="bot-agent-configs">
      {legacy.length ? (
        <View style={styles.subcard}>
          <Text style={styles.warning}>{t("bots.agentLegacy")}</Text>
          <Text style={styles.mono}>
            {legacy.map(([provider, modes]) => provider + " · " + modes[0]).join("\n")}
          </Text>
          <Button
            variant="outline"
            disabled={busy}
            onPress={() => onChange([])}
            testID="bot-agent-clear-legacy"
          >
            {t("bots.agentClearLegacy")}
          </Button>
        </View>
      ) : !configs.length && editing === null ? (
        <Text style={styles.hint} testID="bot-agents-empty">
          {t("bots.agentEmpty")}
        </Text>
      ) : null}
      {configs.map((config, index) => {
        const key = identity(config);
        const entry = providers.find((item) => item.provider === config.provider);
        const model = entry?.models?.find(
          (item) => item.id === config.model && item.isSelectable !== false,
        );
        const mode = entry?.modes?.find((item) => item.id === config.modeId);
        const thinking = model?.thinkingOptions?.find(
          (item) => item.id === config.thinkingOptionId,
        );
        const unavailable = !model || !mode || (config.thinkingOptionId && !thinking);
        const details = [
          mode ? formatAgentModeLabel(mode, t) : config.modeId,
          thinking ? formatThinkingOptionLabel(thinking, t) : config.thinkingOptionId,
          ...Object.entries(config.featureValues).map(
            ([id, value]) => formatAgentFeatureLabel({ id }, t) + " = " + value,
          ),
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <View style={styles.subcard} key={key} testID={"bot-agent-row-" + index}>
            <Text style={styles.subtitle}>
              {(entry?.label || config.provider) + " / " + config.model}
            </Text>
            <Text style={styles.hint}>{details}</Text>
            {unavailable ? <Text style={styles.warning}>{t("bots.agentUnavailable")}</Text> : null}
            {unattended(config.provider, config.modeId) ? (
              <Text style={styles.warning}>{t("bots.unattendedModeHint")}</Text>
            ) : null}
            <View style={styles.row}>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                testID={"bot-agent-edit-" + index}
                onPress={() => edit(key)}
              >
                {t("bots.agentEdit")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                testID={"bot-agent-remove-" + index}
                onPress={() => onChange(configs.filter((item) => item !== config))}
              >
                {t("bots.agentRemove")}
              </Button>
            </View>
          </View>
        );
      })}
      {editing !== null ? (
        <AgentEditor
          {...props}
          initial={initial}
          others={configs.filter((item) => item !== initial)}
          disabled={disabled || (editing !== "" && !initial)}
          onCancel={() => edit(null)}
          onSave={(next) => {
            onChange(
              initial
                ? configs.map((item) => (item === initial ? next : item))
                : [...configs, next],
            );
            edit(null);
          }}
        />
      ) : (
        <Button
          variant="outline"
          disabled={disabled || !providers.length || configs.length >= 64}
          testID="bot-agent-add"
          onPress={() => edit("")}
        >
          {t("bots.agentAdd")}
        </Button>
      )}
      {!providers.length ? <Text style={styles.hint}>{t("bots.noProviders")}</Text> : null}
    </View>
  );
}
