import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  ProviderConnectionAction,
  ProviderConnectionResponseMessage,
} from "@ait/protocol/messages";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";

type Connections = ProviderConnectionResponseMessage["payload"]["connections"];
type Connection = Connections[number];
type Api = NonNullable<Connection["api"]>;
const presets: Record<Api, { label: string; url: string; manual?: boolean }> = {
  "openai-completions": { label: "OpenAI · Chat Completions", url: "https://api.openai.com/v1" },
  "openai-responses": { label: "OpenAI · Responses", url: "https://api.openai.com/v1" },
  deepseek: { label: "DeepSeek", url: "https://api.deepseek.com" },
  "anthropic-messages": { label: "Anthropic · Messages", url: "https://api.anthropic.com" },
  "azure-openai-responses": { label: "Azure OpenAI · Responses", url: "", manual: true },
  "google-generative-ai": {
    label: "Google Gemini",
    url: "https://generativelanguage.googleapis.com/v1beta",
  },
  "google-vertex": {
    label: "Vertex AI · Express",
    url: "https://aiplatform.googleapis.com/v1",
    manual: true,
  },
  "bedrock-converse-stream": {
    label: "Amazon Bedrock · ConverseStream",
    url: "https://bedrock-runtime.us-east-1.amazonaws.com",
    manual: true,
  },
};
const apiOptions = (Object.keys(presets) as Api[]).map((api) => ({
  id: api,
  label: presets[api].label,
  value: api,
  testID: `ait-agent-api-${api}`,
}));
const defaultApi: Api = "openai-completions";
function newDraft(api: Api, name: string) {
  return { api, name, baseUrl: presets[api].url, model: "", apiKey: "" };
}
const blank = newDraft(defaultApi, "");

export function AitConnections({
  serverId,
  onChanged,
}: {
  serverId: string;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const [connections, setConnections] = useState<Connections>([]);
  const [draft, setDraft] = useState(blank);
  const [editing, setEditing] = useState(false);
  const [replaceId, setReplaceId] = useState<string>();
  const [busy, setBusy] = useState(Boolean(client));
  const [manual, setManual] = useState(false);
  const [error, setError] = useState<"error" | "discoveryError" | "refreshError" | null>(null);
  const [tested, setTested] = useState(false);

  useEffect(() => {
    if (!client) {
      setBusy(false);
      return;
    }
    let active = true;
    setBusy(true);
    setError(null);
    void client
      .manageModelConnections("ait-agent", { type: "list" })
      .then(
        (result) => {
          if (active) setConnections(result.connections);
        },
        () => {
          if (active) setError("error");
        },
      )
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [client]);

  if (!client) {
    return (
      <SettingsSection title={t("settings.providers.ait.title")} testID="ait-agent-connections">
        <Text style={settingsStyles.rowError}>{t("common.errors.daemonClientDisconnected")}</Text>
      </SettingsSection>
    );
  }

  function reset() {
    setDraft(blank);
    setTested(false);
    setManual(false);
    setEditing(false);
    setReplaceId(undefined);
  }

  async function run(action: ProviderConnectionAction) {
    if (!client || busy) return;
    setBusy(true);
    setError(null);
    setTested(false);
    try {
      const result = await client.manageModelConnections("ait-agent", action);
      if (action.type === "test") {
        setTested(true);
        return;
      }
      setConnections(result.connections);
      if (action.type === "save") reset();
      if (action.type !== "list") {
        await onChanged().catch(() => setError("refreshError"));
      }
    } catch {
      // Do not render upstream error bodies or a request containing the credential.
      if (action.type === "refresh") setError("refreshError");
      else if ((action.type === "save" || action.type === "test") && !action.connection.model)
        setError("discoveryError");
      else setError("error");
    } finally {
      setBusy(false);
    }
  }

  async function remove(entry: Connections[number]) {
    if (
      await confirmDialog({
        title: t("settings.providers.remove.confirmTitle", { name: entry.name }),
        message: t("settings.providers.ait.remove"),
        confirmLabel: t("settings.providers.remove.confirm"),
        destructive: true,
      })
    ) {
      await run({ type: "delete", id: entry.id });
    }
  }

  function edit(entry?: Connection) {
    const api = entry?.api ?? defaultApi;
    setDraft(
      entry
        ? {
            ...newDraft(api, entry.name),
            baseUrl: entry.baseUrl,
            model: entry.manual ? [entry.model, ...(entry.additionalModels ?? [])].join(", ") : "",
          }
        : blank,
    );
    setManual(Boolean(entry?.manual || presets[api].manual));
    setReplaceId(entry?.id);
    setEditing(true);
    setError(null);
    setTested(false);
  }

  const [model, ...additionalModels] = draft.model
    .split(/[,，]/)
    .map((id) => id.trim())
    .filter(Boolean);
  const connection = {
    name: draft.name.trim(),
    api: draft.api,
    ...(manual ? { model, ...(additionalModels.length ? { additionalModels } : {}) } : {}),
    baseUrl: draft.baseUrl.trim(),
    apiKey: draft.apiKey.trim(),
  };
  const duplicate = connections.some(
    (entry) => entry.id !== replaceId && entry.name.toLowerCase() === connection.name.toLowerCase(),
  );
  const disabled =
    busy ||
    !client ||
    duplicate ||
    !connection.name ||
    !connection.apiKey ||
    !connection.baseUrl ||
    (manual && !model);
  const azure = draft.api === "azure-openai-responses";
  return (
    <SettingsSection
      title={t("settings.providers.ait.title")}
      trailing={
        editing || connections.length >= 64 ? null : (
          <Button variant="outline" size="sm" disabled={busy || !client} onPress={() => edit()}>
            {t("settings.providers.ait.add")}
          </Button>
        )
      }
      description={t("settings.providers.ait.hint")}
      testID="ait-agent-connections"
    >
      <View style={styles.body}>
        {editing ? (
          <View style={[settingsStyles.panel, styles.form]}>
            <SelectField<Api>
              label={t("settings.providers.ait.api")}
              testID="ait-agent-api"
              value={draft.api}
              options={apiOptions}
              selectedDisplay={presets[draft.api]}
              placeholder={t("settings.providers.ait.api")}
              emptyText={t("settings.providers.ait.api")}
              disabled={busy}
              searchable={false}
              onChange={(api) => {
                if (api === draft.api) return;
                setDraft(newDraft(api, draft.name));
                setManual(Boolean(presets[api].manual));
                setTested(false);
                setError(null);
              }}
            />
            {(["name", "baseUrl", "apiKey", "model"] as const).map((key) => {
              if (key === "model" && !manual) return null;
              const label =
                key === "model" && azure
                  ? t("settings.providers.ait.deployment")
                  : t(`settings.providers.ait.${key}`);
              return (
                <Field
                  key={`${draft.api}-${key}`}
                  label={label}
                  error={key === "name" && duplicate ? t("settings.providers.ait.duplicate") : null}
                  hint={key === "model" ? t("settings.providers.ait.multiple") : undefined}
                >
                  <FormTextInput
                    key={key === "apiKey" ? draft.baseUrl : key}
                    testID={`ait-agent-${key}`}
                    accessibilityLabel={label}
                    initialValue={draft[key]}
                    placeholder={
                      key === "baseUrl" && azure
                        ? "https://<resource>.openai.azure.com/openai/v1"
                        : undefined
                    }
                    autoCorrect={false}
                    autoCapitalize="none"
                    autoComplete="off"
                    editable={!busy}
                    secureTextEntry={key === "apiKey"}
                    onChangeText={(value) => {
                      setDraft((current) => ({
                        ...current,
                        [key]: value,
                        ...(key === "baseUrl" ? { apiKey: "" } : {}),
                      }));
                      setTested(false);
                      setError(null);
                    }}
                  />
                </Field>
              );
            })}
            {!presets[draft.api].manual ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onPress={() => {
                  setManual(!manual);
                  setTested(false);
                  setError(null);
                }}
              >
                {manual
                  ? t("settings.providers.ait.automatic")
                  : t("settings.providers.ait.manual")}
              </Button>
            ) : null}
            <Text style={settingsStyles.rowHint}>{t("settings.providers.ait.storage")}</Text>
            <Text style={settingsStyles.rowHint}>
              {manual
                ? t("settings.providers.ait.manualTest")
                : t("settings.providers.ait.autoTest")}
            </Text>
            {replaceId ? (
              <Text style={settingsStyles.rowHint}>{t("settings.providers.ait.remove")}</Text>
            ) : null}
            {tested ? (
              <Text style={settingsStyles.rowHint}>{t("settings.providers.ait.ok")}</Text>
            ) : null}
            <View style={styles.actions}>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onPress={() => void run({ type: "test", connection })}
              >
                {t("settings.providers.ait.test")}
              </Button>
              <Button
                size="sm"
                variant="default"
                disabled={disabled}
                onPress={() =>
                  void run({
                    type: "save",
                    connection,
                    ...(replaceId ? { replaceId } : {}),
                  })
                }
              >
                {t("common.actions.save")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onPress={() => {
                  reset();
                  setError(null);
                }}
              >
                {t("common.actions.cancel")}
              </Button>
            </View>
          </View>
        ) : null}
        {busy ? <Text style={settingsStyles.rowHint}>{t("common.states.loading")}</Text> : null}
        {error ? (
          <View>
            <Text style={settingsStyles.rowError}>{t(`settings.providers.ait.${error}`)}</Text>
            {!editing && error === "error" ? (
              <Button size="sm" onPress={() => void run({ type: "list" })}>
                {t("common.actions.retry")}
              </Button>
            ) : null}
          </View>
        ) : null}
        {!editing &&
          connections.map((entry) => {
            const models = entry.models ?? [entry.model];
            return (
              <View key={entry.id} style={[settingsStyles.panel, styles.connection]}>
                <Text style={settingsStyles.rowTitle}>
                  {entry.name} ·{" "}
                  {models.length === 1
                    ? models[0]
                    : t("settings.providers.models.many", { count: models.length })}
                </Text>
                <Text numberOfLines={1} style={settingsStyles.rowHint}>
                  {presets[entry.api ?? defaultApi].label} · {entry.baseUrl}
                </Text>
                {models.length > 1 ? (
                  <Text numberOfLines={2} style={settingsStyles.rowHint}>
                    {models.join(", ")}
                  </Text>
                ) : null}
                <View style={styles.actions}>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || !client}
                    testID={`ait-agent-edit-${entry.id}`}
                    onPress={() => edit(entry)}
                  >
                    {t("settings.providers.ait.edit")}
                  </Button>
                  {!presets[entry.api ?? defaultApi].manual ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy || !client}
                      onPress={() => void run({ type: "refresh", id: entry.id })}
                    >
                      {t("settings.providers.ait.refresh")}
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy || !client}
                    onPress={() => void remove(entry)}
                  >
                    {t("settings.providers.remove.confirm")}
                  </Button>
                </View>
              </View>
            );
          })}
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.spacing[2] },
  connection: { padding: theme.spacing[3], gap: theme.spacing[1] },
  form: { padding: theme.spacing[3], gap: theme.spacing[3] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
}));
