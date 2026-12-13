import type { ManagedMcpAction, ManagedMcpConfig, ManagedMcpServer } from "@ait/protocol/messages";
import { Plus, Trash2 } from "lucide-react-native";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { SettingsTextAreaCard } from "@/components/settings-textarea";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { catalog, credentialLabelKey, pluginConfig } from "./catalog";
import { isValidMcpName, parseMcpPaste, type McpDraft } from "./config";
import { McpScopePicker, manualScope } from "./scope";
import { styles } from "./shared";

interface ValueRow {
  id: number;
  key: string;
  value: string;
}

function connectionFields(config: ManagedMcpConfig) {
  const stdio = config.type === "stdio";
  const entries = Object.entries((stdio ? config.env : config.headers) ?? {});
  return {
    type: config.type,
    endpoint: stdio ? config.command : config.url,
    args: stdio ? (config.args?.join("\n") ?? "") : "",
    entries: entries.map(([key, value], i) => ({ id: -1 - i, key, value })),
  };
}

const empty: ManagedMcpConfig = { type: "http", url: "" };

export function McpEditor({
  serverId,
  servers,
  server,
  onCancel,
  onSubmit,
  busy,
  error,
}: {
  serverId: string;
  servers: ManagedMcpServer[];
  server?: ManagedMcpServer;
  onCancel: () => void;
  onSubmit: (action: ManagedMcpAction) => void;
  busy: boolean;
  error: string | null;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(server?.name ?? "");
  const [scope, setScope] = useState(server?.scope ?? manualScope);
  const [replace, setReplace] = useState(!server);
  const [draft, setDraft] = useState(() => connectionFields(empty));
  const [credential, setCredential] = useState("");
  const plugin = catalog.find((item) => item.id === server?.pluginId);
  const credentialLabel = plugin?.credential ? t(credentialLabelKey(plugin)) : null;
  const [revision, bump] = useState(0);
  const stdio = draft.type === "stdio";
  const put = (next: McpDraft) => {
    if (!server && next.name) setName(next.name);
    setDraft(connectionFields(next.config));
    bump((n) => n + 1);
  };
  const trimmed = name.trim();
  const nameError = servers.some(
    (other) => other.id !== server?.id && other.name.toLowerCase() === trimmed.toLowerCase(),
  )
    ? t("settings.mcp.conflict")
    : trimmed && !isValidMcpName(trimmed)
      ? t("settings.mcp.invalidName")
      : null;
  const endpoint = draft.endpoint.trim();
  const keys = draft.entries.map((row) => (stdio ? row.key.trim() : row.key.trim().toLowerCase()));
  const invalidEntries =
    new Set(keys).size !== keys.length ||
    draft.entries.some((row) => !row.key.trim() || !row.value);
  const invalidConnection =
    !endpoint || (!stdio && !/^https?:\/\/\S+$/.test(endpoint)) || invalidEntries;
  const submit = () => {
    const values = Object.fromEntries(draft.entries.map((row) => [row.key.trim(), row.value]));
    const config: ManagedMcpConfig = stdio
      ? {
          type: "stdio",
          command: endpoint,
          args: draft.args.split(/\r?\n/).filter(Boolean),
          env: values,
        }
      : { type: "http", url: endpoint, headers: values };
    const rotated = !replace && plugin?.credential && credential.trim() ? plugin : undefined;
    onSubmit({
      action: "save",
      id: server?.id,
      name: trimmed,
      scope,
      ...(replace ? { config } : {}),
      ...(rotated ? { pluginId: rotated.id, config: pluginConfig(rotated, credential) } : {}),
    });
  };
  const remove = async () => {
    if (
      server &&
      (await confirmDialog({
        title: t("settings.mcp.removeTitle"),
        message: t("settings.mcp.removeMessage", { name: server.name }),
        confirmLabel: t("settings.project.scripts.actions.remove"),
        cancelLabel: t("common.actions.cancel"),
        destructive: true,
      }))
    )
      onSubmit({ action: "remove", id: server.id });
  };
  return (
    <>
      <SettingsSection
        title={server ? server.name : t("settings.mcp.add")}
        description={
          server
            ? [server.type, server.endpoint, ...server.secretKeys.map((key) => `${key} ••••`)].join(
                " · ",
              )
            : undefined
        }
      >
        {server ? (
          <View style={styles.row}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>{t("settings.mcp.replace")}</Text>
              <Text style={settingsStyles.rowHint}>{t("settings.mcp.replaceHint")}</Text>
            </View>
            <Switch
              value={replace}
              onValueChange={(next) => {
                // The credential field remounts empty, so never send a value it no longer shows.
                setCredential("");
                setReplace(next);
              }}
              accessibilityLabel={t("settings.mcp.replace")}
            />
          </View>
        ) : null}
        {replace ? <Prefill key={`prefill-${revision}`} put={put} /> : null}
        <View style={styles.fields} key={revision}>
          <Field label={t("settings.host.terminalProfiles.nameLabel")} error={nameError}>
            <FormTextInput
              accessibilityLabel={t("settings.host.terminalProfiles.nameLabel")}
              initialValue={name}
              onChangeText={setName}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="my-server"
            />
          </Field>
          {!replace && plugin?.credential && credentialLabel ? (
            <Field label={credentialLabel} hint={t("settings.mcp.market.keepCredential")}>
              <FormTextInput
                accessibilityLabel={credentialLabel}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                initialValue=""
                secureTextEntry
                onChangeText={setCredential}
                placeholder={
                  plugin.config.type === "stdio" ? plugin.credential.key : credentialLabel
                }
                testID="mcp-plugin-credential"
              />
            </Field>
          ) : null}
          {replace ? (
            <>
              <SegmentedControl
                size="sm"
                value={draft.type}
                options={[
                  { value: "http", label: "HTTP" },
                  { value: "stdio", label: "stdio" },
                ]}
                onValueChange={(type) =>
                  put({ config: type === "http" ? empty : { type: "stdio", command: "" } })
                }
              />
              <Field label={stdio ? t("settings.host.terminalProfiles.commandLabel") : "URL"}>
                <FormTextInput
                  accessibilityLabel={
                    stdio ? t("settings.host.terminalProfiles.commandLabel") : "URL"
                  }
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder={stdio ? "npx" : "https://…/mcp"}
                  initialValue={draft.endpoint}
                  onChangeText={(value) => setDraft({ ...draft, endpoint: value })}
                />
              </Field>
              {stdio ? (
                <Field label={t("settings.mcp.args")}>
                  <SettingsTextAreaCard
                    value={draft.args}
                    accessibilityLabel={t("settings.mcp.args")}
                    onChangeText={(args) => setDraft({ ...draft, args })}
                  />
                </Field>
              ) : null}
              <Values
                rows={draft.entries}
                onChange={(entries) => setDraft({ ...draft, entries })}
                label={t(stdio ? "settings.mcp.env" : "settings.mcp.headers")}
                invalid={invalidEntries}
              />
            </>
          ) : null}
        </View>
      </SettingsSection>
      <McpScopePicker scope={scope} onChange={setScope} serverId={serverId} />
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
      <View style={styles.actions}>
        <Button
          variant="default"
          onPress={submit}
          loading={busy}
          disabled={
            !trimmed ||
            Boolean(nameError) ||
            (replace && invalidConnection) ||
            (scope.mode === "only" && !scope.projectIds.length)
          }
        >
          {t("common.actions.save")}
        </Button>
        <Button variant="outline" onPress={onCancel} disabled={busy}>
          {t("common.actions.cancel")}
        </Button>
        {server ? (
          <Button leftIcon={Trash2} variant="ghost" onPress={remove} disabled={busy}>
            {t("settings.project.scripts.actions.remove")}
          </Button>
        ) : null}
      </View>
    </>
  );
}

function Prefill({ put }: { put: (draft: McpDraft) => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  return (
    <>
      <Field
        label={t("settings.mcp.paste")}
        error={invalid ? t("settings.mcp.invalidPaste") : null}
      >
        <SettingsTextAreaCard
          value={text}
          onChangeText={(value) => {
            setText(value);
            setInvalid(false);
          }}
          accessibilityLabel={t("settings.mcp.paste")}
          placeholder="npx -y @playwright/mcp@latest"
        />
      </Field>
      <View style={styles.actions}>
        <Button
          size="sm"
          disabled={!text.trim()}
          onPress={() => {
            const draft = parseMcpPaste(text);
            if (draft) put(draft);
            else setInvalid(true);
          }}
        >
          {t("settings.mcp.fill")}
        </Button>
      </View>
    </>
  );
}

function Values({
  rows,
  onChange,
  label,
  invalid,
}: {
  rows: ValueRow[];
  onChange: (entries: ValueRow[]) => void;
  label: string;
  invalid: boolean;
}) {
  const { t } = useTranslation();
  const next = useRef(0);
  const update = (row: ValueRow) => onChange(rows.map((item) => (item.id === row.id ? row : item)));
  return (
    <Field label={label} error={invalid ? t("settings.mcp.invalidEntries") : null}>
      {rows.map((row) => (
        <View style={styles.row} key={row.id}>
          <View style={styles.field}>
            <FormTextInput
              initialValue={row.key}
              onChangeText={(key) => update({ ...row, key })}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel={t("settings.mcp.key")}
              placeholder={t("settings.mcp.key")}
            />
          </View>
          <View style={styles.field}>
            <FormTextInput
              initialValue={row.value}
              onChangeText={(value) => update({ ...row, value })}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              accessibilityLabel={t("settings.mcp.value")}
              placeholder={
                row.key.toLowerCase() === "authorization" ? "Bearer …" : t("settings.mcp.value")
              }
            />
          </View>
          <Button
            size="sm"
            variant="ghost"
            leftIcon={Trash2}
            accessibilityLabel={t("settings.project.scripts.actions.remove")}
            onPress={() => onChange(rows.filter((item) => item.id !== row.id))}
          />
        </View>
      ))}
      <View style={styles.actions}>
        <Button
          size="sm"
          variant="outline"
          leftIcon={Plus}
          onPress={() => onChange([...rows, { id: next.current++, key: "", value: "" }])}
        >
          {label}
        </Button>
      </View>
    </Field>
  );
}
