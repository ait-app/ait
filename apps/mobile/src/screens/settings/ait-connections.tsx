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
import { Field, FormTextInput } from "@/components/ui/form-field";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";

type Connections = ProviderConnectionResponseMessage["payload"]["connections"];
const blank = { name: "", baseUrl: "https://api.openai.com/v1", model: "", apiKey: "" };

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
  const [busy, setBusy] = useState(true);
  const [manual, setManual] = useState(false);
  const [error, setError] = useState<"error" | "discoveryError" | "refreshError" | null>(null);
  const [tested, setTested] = useState(false);

  useEffect(() => {
    if (!client) return;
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

  function reset() {
    setDraft(blank);
    setTested(false);
    setManual(false);
    setEditing(false);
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

  const connection = {
    name: draft.name.trim(),
    ...(manual ? { model: draft.model.trim() } : {}),
    baseUrl: draft.baseUrl.trim(),
    apiKey: draft.apiKey.trim(),
  };
  const disabled = busy || !client || Object.values(connection).some((value) => !value);
  return (
    <SettingsSection
      title="AIT Agent"
      description={t("settings.providers.ait.hint")}
      testID="ait-agent-connections"
    >
      <View style={styles.body}>
        {connections.map((entry) => {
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
                {entry.baseUrl}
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
                  onPress={() => void run({ type: "refresh", id: entry.id })}
                >
                  {t("settings.providers.ait.refresh")}
                </Button>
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
        {editing ? (
          <View style={[settingsStyles.panel, styles.form]}>
            {(["name", "baseUrl", "apiKey", "model"] as const).map((key) => {
              if (key === "model" && !manual) return null;
              const label = t(`settings.providers.ait.${key}`);
              return (
                <Field key={key} label={label}>
                  <FormTextInput
                    testID={`ait-agent-${key}`}
                    accessibilityLabel={label}
                    initialValue={draft[key]}
                    autoCorrect={false}
                    autoCapitalize="none"
                    autoComplete="off"
                    editable={!busy}
                    secureTextEntry={key === "apiKey"}
                    onChangeText={(value) => {
                      setDraft((current) => ({ ...current, [key]: value }));
                      setTested(false);
                      setError(null);
                    }}
                  />
                </Field>
              );
            })}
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
              {manual ? t("settings.providers.ait.automatic") : t("settings.providers.ait.manual")}
            </Button>
            <Text style={settingsStyles.rowHint}>{t("settings.providers.ait.storage")}</Text>
            <Text style={settingsStyles.rowHint}>
              {manual
                ? t("settings.providers.ait.manualTest")
                : t("settings.providers.ait.autoTest")}
            </Text>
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
                onPress={() => void run({ type: "save", connection })}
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
        ) : (
          <Button
            variant="outline"
            size="sm"
            disabled={busy || !client}
            onPress={() => setEditing(true)}
          >
            {t("settings.providers.ait.add")}
          </Button>
        )}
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
