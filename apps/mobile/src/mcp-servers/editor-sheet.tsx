import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Plus, Trash2 } from "lucide-react-native";
import type { McpCellState, McpProvider, McpServer, McpTransport } from "@ait/protocol/messages";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SelectField } from "@/components/ui/select-field";
import { destructiveIconColorMapping } from "@/components/ui/icon-color";
import { useIsCompactFormFactor } from "@/constants/layout";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE } from "@/styles/theme";
import { toErrorMessage } from "@/utils/error-messages";
import {
  activeRows,
  draftFromConfig,
  draftToConfig,
  emptyDraft,
  hasInvalidRows,
  hasValidUrl,
  isCompleteDraft,
  MCP_TRANSPORTS,
  nameError,
  transportLabel,
  type McpDraft,
  type ValueRow,
} from "./draft";
import { mcpProviderLabel, ProviderSwitchRow } from "./provider-switch-row";
import type { McpServersState } from "./use-mcp-servers";

const ThemedTrash2 = withUnistyles(Trash2);
const removeIcon = <ThemedTrash2 size={ICON_SIZE.sm} uniProps={destructiveIconColorMapping} />;

interface McpEditorSheetProps {
  serverId: string;
  /** Ready CLIs only. */
  providers: McpProvider[];
  /** Null adds a new server. */
  server: McpServer | null;
  takenNames: string[];
  busy: boolean;
  getDefinition: McpServersState["getDefinition"];
  onSave: McpServersState["save"];
  onClose: () => void;
}

type Definition =
  | { status: "loading" }
  | { status: "failed"; message: string }
  /** `source` is the CLI the form started from; `version` remounts the inputs. */
  | { status: "ready"; source?: string; version: number };

/** The CLIs that hold the server, those where it is on first. */
function holdersOf(server: McpServer | null): string[] {
  const inState = (state: McpCellState) =>
    server?.cells.filter((cell) => cell.state === state).map((cell) => cell.provider) ?? [];
  return [...inState("enabled"), ...inState("disabled")];
}

export function McpEditorSheet({
  serverId,
  providers,
  server,
  takenNames,
  busy,
  getDefinition,
  onSave,
  onClose,
}: McpEditorSheetProps) {
  const { t } = useTranslation();
  const editing = server !== null;
  const holders = useMemo(() => holdersOf(server), [server]);
  const [name, setName] = useState(server?.name ?? "");
  const [targets, setTargets] = useState<string[]>(holders);
  // Until the user picks a CLI the host does: one it can read, where the server is on if any.
  const [chosen, setChosen] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState<McpDraft>(emptyDraft);
  const [definition, setDefinition] = useState<Definition>(
    editing ? { status: "loading" } : { status: "ready", version: 0 },
  );
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const version = useRef(0);
  const loadRef = useRef(getDefinition);
  loadRef.current = getDefinition;
  const serverName = server?.name;

  useEffect(() => {
    if (serverName === undefined) return;
    let current = true;
    setDefinition({ status: "loading" });
    loadRef
      .current(serverName, chosen)
      .then((result) => {
        if (!current) return;
        setDraft(draftFromConfig(result.config));
        version.current += 1;
        setDefinition({ status: "ready", source: result.provider, version: version.current });
      })
      .catch((error: unknown) => {
        if (current) setDefinition({ status: "failed", message: toErrorMessage(error) });
      });
    return () => {
      current = false;
    };
  }, [serverName, chosen, attempt]);

  const patch = useCallback((next: Partial<McpDraft>) => {
    setFailure(null);
    setDraft((previous) => ({ ...previous, ...next }));
  }, []);

  const trimmedName = serverName ?? name.trim();
  const nameProblem = editing || !trimmedName ? null : nameError(trimmedName, takenNames);
  const targetProviders = providers.filter((provider) => targets.includes(provider.id));
  const lacking = targetProviders.filter((provider) => !provider.transports.includes(draft.type));
  const hasCwd = draft.type === "stdio" && draft.cwd.trim() !== "";
  const lackingCwd = targetProviders.filter((provider) => hasCwd && !provider.supportsCwd);
  const typeOptions = MCP_TRANSPORTS.filter(
    (type) => type === draft.type || providers.some((p) => p.transports.includes(type)),
  ).map((type) => ({
    value: type,
    label: transportLabel(type),
    disabled: saving,
    testID: `mcp-type-${type}`,
  }));
  const canSave =
    definition.status === "ready" &&
    !busy &&
    !saving &&
    (editing || (trimmedName !== "" && !nameProblem)) &&
    targetProviders.length > 0 &&
    lacking.length === 0 &&
    lackingCwd.length === 0 &&
    isCompleteDraft(draft);

  let targetsHint: string | undefined;
  if (targetProviders.length === 0) targetsHint = t("settings.mcp.targetsRequired");
  else if (editing) targetsHint = t("settings.mcp.targetsHint");

  const submit = async () => {
    if (!canSave || definition.status !== "ready") return;
    setSaving(true);
    setFailure(null);
    const message = await onSave({
      name: trimmedName,
      mode: editing ? "update" : "create",
      ...(definition.source ? { source: definition.source } : {}),
      config: draftToConfig(draft),
      providers: targetProviders.map((provider) => provider.id),
    });
    setSaving(false);
    if (message === null) onClose();
    else setFailure(message);
  };

  // Closing would hide whether the save went through.
  const dismiss = () => {
    if (!saving) onClose();
  };

  const source = chosen ?? (definition.status === "ready" ? definition.source : undefined);
  const header = useMemo<SheetHeader>(
    () => ({
      title: editing
        ? t("settings.mcp.editTitle", { name: serverName })
        : t("settings.mcp.addTitle"),
    }),
    [editing, serverName, t],
  );
  const footer = (
    <View style={styles.footer}>
      <Button variant="secondary" style={styles.footerButton} onPress={dismiss} disabled={saving}>
        {t("common.actions.cancel")}
      </Button>
      <Button
        variant="default"
        style={styles.footerButton}
        onPress={() => void submit()}
        disabled={!canSave}
        loading={saving}
        testID="mcp-save"
      >
        {t("common.actions.save")}
      </Button>
    </View>
  );

  return (
    <AdaptiveModalSheet
      visible
      header={header}
      onClose={dismiss}
      footer={footer}
      desktopMaxWidth={560}
      testID="mcp-editor"
    >
      <View style={styles.body}>
        {editing ? null : (
          <Field
            label={t("settings.mcp.name")}
            error={nameProblem ? t(`settings.mcp.nameErrors.${nameProblem}`) : null}
          >
            <FormTextInput
              accessibilityLabel={t("settings.mcp.name")}
              initialValue=""
              editable={!saving}
              onChangeText={setName}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="my-server"
            />
          </Field>
        )}
        {server?.differs && holders.length > 1 ? (
          <SelectField
            label={t("settings.mcp.startFrom")}
            hint={t("settings.mcp.startFromHint")}
            value={source ?? null}
            selectedDisplay={source ? { label: mcpProviderLabel(source) } : null}
            options={holders.map((id) => ({
              id,
              value: id,
              label: mcpProviderLabel(id),
              testID: `mcp-source-${id}`,
            }))}
            onChange={(id) => {
              // Choosing the same one again would only discard what was typed.
              if (id !== source) setChosen(id);
            }}
            placeholder=""
            emptyText=""
            disabled={saving}
            triggerTestID="mcp-source"
          />
        ) : null}
        {definition.status === "loading" ? (
          <Text style={settingsStyles.rowHint}>{t("common.states.loading")}</Text>
        ) : null}
        {definition.status === "failed" ? (
          <View style={styles.retry}>
            <Text accessibilityRole="alert" style={settingsStyles.rowError}>
              {definition.message}
            </Text>
            <Button size="sm" variant="outline" onPress={() => setAttempt((value) => value + 1)}>
              {t("common.actions.retry")}
            </Button>
          </View>
        ) : null}
        {definition.status === "ready" ? (
          <Transport
            key={definition.version}
            draft={draft}
            types={typeOptions}
            typeProblem={
              lacking.length > 0
                ? t("settings.mcp.unsupportedTargets", {
                    clis: lacking.map((provider) => mcpProviderLabel(provider.id)).join(", "),
                    type: transportLabel(draft.type),
                  })
                : null
            }
            cwdProblem={
              lackingCwd.length > 0
                ? t("settings.mcp.unsupportedCwd", {
                    clis: lackingCwd.map((provider) => mcpProviderLabel(provider.id)).join(", "),
                  })
                : null
            }
            disabled={saving}
            onChange={patch}
          />
        ) : null}
        {definition.status === "ready" ? (
          <Field label={t("settings.mcp.targets")} hint={targetsHint}>
            <View style={settingsStyles.card}>
              {providers.map((provider, index) => {
                const selected = targets.includes(provider.id);
                const supports = provider.transports.includes(draft.type);
                return (
                  <ProviderSwitchRow
                    key={provider.id}
                    provider={provider.id}
                    serverId={serverId}
                    hint={
                      supports
                        ? null
                        : t("settings.mcp.noTransport", { type: transportLabel(draft.type) })
                    }
                    value={selected}
                    disabled={saving || (!selected && !supports)}
                    separated={index > 0}
                    accessibilityLabel={mcpProviderLabel(provider.id)}
                    testID={`mcp-target-${provider.id}`}
                    onValueChange={(next) =>
                      setTargets((previous) =>
                        next
                          ? [...previous, provider.id]
                          : previous.filter((id) => id !== provider.id),
                      )
                    }
                  />
                );
              })}
            </View>
          </Field>
        ) : null}
        {failure ? (
          <Text accessibilityRole="alert" style={settingsStyles.rowError} testID="mcp-save-error">
            {failure}
          </Text>
        ) : null}
      </View>
    </AdaptiveModalSheet>
  );
}

function Transport({
  draft,
  types,
  typeProblem,
  cwdProblem,
  disabled,
  onChange,
}: {
  draft: McpDraft;
  types: { value: McpTransport; label: string; disabled: boolean; testID: string }[];
  /** Which chosen CLIs cannot use the type. */
  typeProblem: string | null;
  /** Which chosen CLIs cannot set a working directory. */
  cwdProblem: string | null;
  disabled: boolean;
  onChange: (next: Partial<McpDraft>) => void;
}) {
  const { t } = useTranslation();
  const stdio = draft.type === "stdio";
  const rows = activeRows(draft);
  const setRows = (next: ValueRow[]) => onChange(stdio ? { env: next } : { headers: next });
  return (
    <>
      <Field label={t("settings.mcp.type")}>
        <SegmentedControl
          size="sm"
          value={draft.type}
          options={types}
          onValueChange={(type) => onChange({ type })}
        />
        {typeProblem ? (
          <Text accessibilityRole="alert" style={settingsStyles.rowError}>
            {typeProblem}
          </Text>
        ) : null}
      </Field>
      {stdio ? (
        <>
          <Field label={t("settings.mcp.command")}>
            <FormTextInput
              key="command"
              accessibilityLabel={t("settings.mcp.command")}
              initialValue={draft.command}
              editable={!disabled}
              onChangeText={(command) => onChange({ command })}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="npx"
            />
          </Field>
          <Field label={t("settings.mcp.args")}>
            <FormTextInput
              key="args"
              accessibilityLabel={t("settings.mcp.args")}
              initialValue={draft.args}
              editable={!disabled}
              onChangeText={(args) => onChange({ args })}
              autoCapitalize="none"
              autoCorrect={false}
              multiline
              style={styles.args}
            />
          </Field>
          <Field label={t("settings.mcp.cwd")} error={cwdProblem}>
            <FormTextInput
              key="cwd"
              accessibilityLabel={t("settings.mcp.cwd")}
              initialValue={draft.cwd}
              editable={!disabled}
              onChangeText={(cwd) => onChange({ cwd })}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </Field>
        </>
      ) : (
        <Field
          label="URL"
          error={draft.url && !hasValidUrl(draft) ? t("settings.mcp.invalidUrl") : null}
        >
          <FormTextInput
            key="url"
            accessibilityLabel="URL"
            initialValue={draft.url}
            editable={!disabled}
            onChangeText={(url) => onChange({ url })}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder="https://example.com/mcp"
          />
        </Field>
      )}
      <Values
        key={stdio ? "env" : "headers"}
        label={t(stdio ? "settings.mcp.env" : "settings.mcp.headers")}
        rows={rows}
        invalid={rows.length > 0 && hasInvalidRows(draft)}
        disabled={disabled}
        onChange={setRows}
      />
    </>
  );
}

function Values({
  label,
  rows,
  invalid,
  disabled,
  onChange,
}: {
  label: string;
  rows: ValueRow[];
  invalid: boolean;
  disabled: boolean;
  onChange: (rows: ValueRow[]) => void;
}) {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const nextId = useRef(Math.max(0, ...rows.map((row) => row.id + 1)));
  const update = (row: ValueRow) => onChange(rows.map((item) => (item.id === row.id ? row : item)));
  return (
    <Field label={label} error={invalid ? t("settings.mcp.invalidEntries") : null}>
      {rows.map((row) => (
        <View style={styles.entry} key={row.id}>
          <View style={[styles.entryInputs, compact && styles.entryStacked]}>
            <View style={compact ? undefined : styles.entryInput}>
              <FormTextInput
                accessibilityLabel={t("settings.mcp.key")}
                placeholder={t("settings.mcp.key")}
                initialValue={row.key}
                editable={!disabled}
                onChangeText={(key) => update({ ...row, key })}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </View>
            <View style={compact ? undefined : styles.entryInput}>
              <FormTextInput
                accessibilityLabel={t("settings.mcp.value")}
                placeholder={
                  row.savedKey === row.key ? t("settings.mcp.saved") : t("settings.mcp.value")
                }
                initialValue={row.value}
                editable={!disabled}
                onChangeText={(value) => update({ ...row, value })}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
              />
            </View>
          </View>
          <Button
            size="sm"
            variant="ghost"
            leftIcon={removeIcon}
            disabled={disabled}
            accessibilityLabel={
              row.key.trim()
                ? t("settings.mcp.removeEntry", { key: row.key.trim() })
                : t("settings.mcp.removeBlankEntry")
            }
            onPress={() => onChange(rows.filter((item) => item.id !== row.id))}
          />
        </View>
      ))}
      <View style={styles.wrap}>
        <Button
          size="sm"
          variant="outline"
          leftIcon={Plus}
          disabled={disabled}
          onPress={() => {
            const id = nextId.current++;
            onChange([...rows, { id, key: "", value: "", savedKey: null }]);
          }}
        >
          {t("settings.mcp.addEntry")}
        </Button>
      </View>
    </Field>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.spacing[4], paddingBottom: theme.spacing[2] },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  args: { minHeight: 80, textAlignVertical: "top" },
  retry: { alignItems: "flex-start", gap: theme.spacing[2] },
  entry: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  entryInputs: { flex: 1, minWidth: 0, flexDirection: "row", gap: theme.spacing[2] },
  entryStacked: { flexDirection: "column" },
  entryInput: { flex: 1, minWidth: 0 },
  footer: { flex: 1, flexDirection: "row", gap: theme.spacing[2] },
  footerButton: { flex: 1 },
}));
