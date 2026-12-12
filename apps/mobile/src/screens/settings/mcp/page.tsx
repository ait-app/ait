import type {
  ManagedMcpAction,
  ManagedMcpCandidate,
  ManagedMcpResult,
  ManagedMcpServer,
} from "@ait/protocol/messages";
import { AGENT_PROVIDER_DEFINITIONS } from "@ait/protocol/provider-manifest";
import { ChevronDown, ChevronUp, Pencil, Store, Zap } from "lucide-react-native";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import type { Plugin } from "./catalog";
import { PluginIcon } from "./plugin-icon";
import { PluginInstall } from "./install";
import { defaultFilter, MarketHeader, Marketplace, type MarketTab } from "./marketplace";
import { McpEditor } from "./editor";
import { manualScope, McpScopePicker } from "./scope";
import { styles, useMcpSettings } from "./shared";

type Screen =
  | { kind: "list" }
  | { kind: "install"; plugin: Plugin }
  | { kind: "edit"; server?: ManagedMcpServer }
  | { kind: "import"; scan: ManagedMcpResult };
type TestResult = { id: string; toolCount?: number; error?: string };
const providers = new Map(AGENT_PROVIDER_DEFINITIONS.map(({ id, label }) => [id, label]));

function providerLabel(id: string) {
  return id === "claude" ? "Claude Code" : (providers.get(id) ?? id);
}

export function McpServersPage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const { query, run, pending, error, clearError } = useMcpSettings(serverId);
  const [screen, setScreen] = useState<Screen>({ kind: "list" });
  const [tab, setTab] = useState<MarketTab>("discover");
  const [filter, setFilter] = useState(defaultFilter);
  const [notice, setNotice] = useState("");
  const [test, setTest] = useState<TestResult | null>(null);
  const busy = pending !== null;
  const show = (next: Screen) => {
    setScreen(next);
    setNotice("");
    clearError();
    setTest(null);
  };
  const cancel = () => show({ kind: "list" });
  const submit = async (action: ManagedMcpAction) => {
    if (action.action === "test") setTest({ id: action.id });
    const result = await run(action);
    if (!result) {
      setTest(null);
      return;
    }
    if (action.action === "scan") show({ kind: "import", scan: result });
    else if (action.action === "test")
      setTest({ id: action.id, toolCount: result.toolCount, error: result.testError });
    else {
      cancel();
      setTab("installed");
      if (action.action === "save" && action.pluginId && screen.kind === "install") {
        setNotice(t("settings.mcp.market.installedMessage", { name: screen.plugin.label }));
      }
    }
  };
  const testConnection = async (server: ManagedMcpServer) => {
    if (
      server.type === "stdio" &&
      !(await confirmDialog({
        title: t("settings.mcp.test"),
        message: t("settings.mcp.testLocal", { name: server.name, command: server.endpoint }),
        confirmLabel: t("settings.mcp.test"),
        cancelLabel: t("common.actions.cancel"),
      }))
    )
      return;
    await submit({ action: "test", id: server.id });
  };

  if (!query.isEnabled)
    return <Text style={settingsStyles.rowHint}>{t("settings.mcp.unavailable")}</Text>;
  if (!query.data && query.error)
    return (
      <View style={styles.fields}>
        <Text style={settingsStyles.rowError}>{query.error.message}</Text>
        <Button variant="outline" onPress={() => void query.refetch()}>
          {t("common.actions.retry")}
        </Button>
      </View>
    );
  if (!query.data) return <Text style={settingsStyles.rowHint}>{t("common.states.loading")}</Text>;
  const servers = query.data.servers;
  if (screen.kind !== "list") {
    const form = { serverId, onCancel: cancel, onSubmit: submit, busy, error };
    return (
      <View style={styles.detail}>
        {screen.kind === "import" ? (
          <ImportPreview {...form} scan={screen.scan} />
        ) : screen.kind === "install" ? (
          <PluginInstall {...form} servers={servers} plugin={screen.plugin} />
        ) : (
          <McpEditor {...form} servers={servers} server={screen.server} />
        )}
      </View>
    );
  }

  const selectTab = (next: MarketTab) => {
    setTab(next);
    setNotice("");
    clearError();
  };
  return (
    <View testID="settings-mcp">
      <MarketHeader
        tab={tab}
        count={servers.length}
        busy={busy}
        scanning={pending === "scan"}
        onTab={selectTab}
        onScan={() => void submit({ action: "scan" })}
        onAdd={() => show({ kind: "edit" })}
      />
      {error || query.error ? (
        <Text style={settingsStyles.rowError}>{error ?? query.error?.message}</Text>
      ) : null}
      {tab === "discover" ? (
        <Marketplace
          servers={servers}
          busy={busy}
          filter={filter}
          onFilter={setFilter}
          onSelect={(plugin, server) =>
            show(server ? { kind: "edit", server } : { kind: "install", plugin })
          }
        />
      ) : (
        <>
          {notice ? (
            <Text accessibilityLiveRegion="polite" style={styles.success}>
              {notice}
            </Text>
          ) : null}
          {!servers.length ? (
            <View style={styles.actions}>
              <Text style={settingsStyles.rowHint}>{t("settings.mcp.empty")}</Text>
              <Button
                size="sm"
                leftIcon={Store}
                variant="outline"
                onPress={() => selectTab("discover")}
              >
                {t("settings.mcp.market.browse")}
              </Button>
            </View>
          ) : null}
          <View style={settingsStyles.card}>
            {servers.map((server, index) => (
              <View
                key={server.id}
                style={[styles.installedRow, index > 0 && settingsStyles.rowBorder]}
              >
                <View style={styles.summary}>
                  <PluginIcon id={server.pluginId ?? "custom"} size={38} />
                  <View style={styles.field}>
                    <Summary item={server} />
                    {!busy && test?.id === server.id ? (
                      <Text style={test.error ? settingsStyles.rowError : styles.success}>
                        {test.error ?? t("settings.mcp.testResult", { total: test.toolCount })}
                      </Text>
                    ) : null}
                  </View>
                </View>
                <View style={styles.actions}>
                  <Button
                    variant="ghost"
                    size="sm"
                    leftIcon={Zap}
                    disabled={busy}
                    loading={pending === "test" && test?.id === server.id}
                    onPress={() => void testConnection(server)}
                  >
                    {t("settings.mcp.test")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    leftIcon={Pencil}
                    disabled={busy}
                    onPress={() => show({ kind: "edit", server })}
                  >
                    {t("settings.project.scripts.actions.edit")}
                  </Button>
                </View>
              </View>
            ))}
          </View>
        </>
      )}
    </View>
  );
}

function Summary({ item }: { item: ManagedMcpServer | ManagedMcpCandidate }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const source = item.source && providerLabel(item.source);
  const scope = "scope" in item ? item.scope : null;
  const count = scope?.projectIds.length;
  const scopeLabel =
    scope &&
    (scope.mode === "all" && count
      ? t("settings.mcp.except", { total: count })
      : scope.mode === "only"
        ? `${t("settings.mcp.only")} (${count})`
        : t(`settings.mcp.${scope.mode}`));
  return (
    <View>
      <Text style={settingsStyles.rowTitle}>{[item.name, source].filter(Boolean).join(" · ")}</Text>
      <Text style={settingsStyles.rowHint}>
        {[item.type, item.endpoint, scopeLabel, ...item.secretKeys.map((key) => `${key} ••••`)]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      {!item.providers.length ? (
        <Text style={settingsStyles.rowHint}>{t("settings.mcp.noProviders")}</Text>
      ) : (
        <View style={styles.actions}>
          <Button
            size="xs"
            variant="ghost"
            leftIcon={expanded ? ChevronUp : ChevronDown}
            accessibilityState={{ expanded }}
            onPress={() => setExpanded(!expanded)}
          >
            {t("settings.mcp.market.supportedProviders")} ({item.providers.length})
          </Button>
          {expanded ? (
            <Text style={settingsStyles.rowHint}>
              {item.providers.map(providerLabel).join(", ")}
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );
}

function ImportPreview({
  serverId,
  scan,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  serverId: string;
  scan: ManagedMcpResult;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (action: ManagedMcpAction) => void;
}) {
  const { t } = useTranslation();
  const [choices, setChoices] = useState(() => new Map<string, string>());
  const [scope, setScope] = useState(manualScope);
  const candidates = scan.candidates ?? [];
  const available = candidates.filter((item) => !item.conflict);
  const any = available.length > 0;
  const all = new Map(available.map((item) => [item.name.toLowerCase(), item.key]));
  return (
    <>
      <SettingsSection title={t("settings.mcp.scan")} description={t("settings.mcp.importHint")}>
        {!candidates.length ? (
          <Text style={settingsStyles.rowHint}>{t("settings.mcp.noCandidates")}</Text>
        ) : null}
        {all.size > 1 && all.size === available.length && all.size + scan.servers.length <= 64 ? (
          <View style={styles.actions}>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || choices.size === all.size}
              onPress={() => setChoices(all)}
            >
              {t("common.actions.selectAll")}
            </Button>
          </View>
        ) : null}
        <View style={settingsStyles.card}>
          {candidates.map((item, index) => {
            const name = item.name.toLowerCase();
            return (
              <View
                key={item.key}
                style={[settingsStyles.row, index > 0 && settingsStyles.rowBorder]}
              >
                <View style={settingsStyles.rowContent}>
                  <Summary item={item} />
                  {item.conflict ? (
                    <Text style={settingsStyles.rowError}>{t("settings.mcp.conflict")}</Text>
                  ) : null}
                </View>
                <Switch
                  accessibilityLabel={`${item.source} ${item.name}`}
                  disabled={
                    item.conflict ||
                    busy ||
                    (!choices.has(name) && choices.size + scan.servers.length >= 64)
                  }
                  value={choices.get(name) === item.key}
                  onValueChange={(checked) =>
                    setChoices((previous) => {
                      const next = new Map(previous);
                      if (checked) next.set(name, item.key);
                      else next.delete(name);
                      return next;
                    })
                  }
                />
              </View>
            );
          })}
        </View>
        {scan.issues?.length ? (
          <Text style={settingsStyles.rowError}>{scan.issues.join("\n")}</Text>
        ) : null}
      </SettingsSection>
      {any ? <McpScopePicker serverId={serverId} scope={scope} onChange={setScope} /> : null}
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
      <View style={styles.actions}>
        {any ? (
          <Button
            variant="default"
            disabled={!choices.size || (scope.mode === "only" && !scope.projectIds.length)}
            loading={busy}
            onPress={() => onSubmit({ action: "import", keys: [...choices.values()], scope })}
          >
            {t("settings.mcp.import", { total: choices.size })}
          </Button>
        ) : null}
        <Button variant="outline" disabled={busy} onPress={onCancel}>
          {t("common.actions.cancel")}
        </Button>
      </View>
    </>
  );
}
