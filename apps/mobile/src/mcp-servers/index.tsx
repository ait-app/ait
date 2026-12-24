import { useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  Text,
  View,
  type GestureResponderEvent,
  type PressableStateCallbackType,
} from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ChevronRight, MoreHorizontal, Pencil, Plus, RotateCw, Trash2 } from "lucide-react-native";
import type { McpServer } from "@ait/protocol/messages";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  destructiveIconColorMapping,
  foregroundIconColorMapping,
  mutedIconColorMapping,
} from "@/components/ui/icon-color";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE } from "@/styles/theme";
import { confirmDialog } from "@/utils/confirm-dialog";
import { transportLabel } from "./draft";
import { McpEditorSheet } from "./editor-sheet";
import { mcpProviderLabel } from "./provider-switch-row";
import { McpServerSheet } from "./server-sheet";
import { useMcpServers } from "./use-mcp-servers";

const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedMoreHorizontal = withUnistyles(MoreHorizontal);
const ThemedPencil = withUnistyles(Pencil);
const ThemedTrash2 = withUnistyles(Trash2);

const editIcon = <ThemedPencil size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />;
const removeIcon = <ThemedTrash2 size={ICON_SIZE.md} uniProps={destructiveIconColorMapping} />;

type OpenSheet =
  | { kind: "server"; name: string }
  /** `server: null` adds one. */
  | { kind: "editor"; server: McpServer | null };

export function McpServersPage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const mcp = useMcpServers(serverId);
  const { snapshot, refresh } = mcp;
  const [sheet, setSheet] = useState<OpenSheet | null>(null);
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );
  const closeSheet = useCallback(() => setSheet(null), []);

  const loadError = mcp.error ? (
    <View style={styles.retry}>
      <Text accessibilityRole="alert" style={settingsStyles.rowError}>
        {mcp.error.message}
      </Text>
      <Button variant="outline" size="sm" onPress={() => void refresh()} loading={mcp.refreshing}>
        {t("common.actions.retry")}
      </Button>
    </View>
  ) : null;

  // Stays open while the host is out of reach: it holds what was typed and reports a failed save.
  const ready = snapshot?.providers.filter((provider) => provider.status === "ready") ?? [];
  const editor =
    sheet?.kind === "editor" ? (
      <McpEditorSheet
        key="editor"
        serverId={serverId}
        providers={ready}
        server={sheet.server}
        takenNames={snapshot?.servers.map((server) => server.name) ?? []}
        busy={mcp.busy || !mcp.available}
        getDefinition={mcp.getDefinition}
        onSave={mcp.save}
        onClose={closeSheet}
      />
    ) : null;

  if (!mcp.available || !snapshot) {
    let content: ReactNode;
    if (!mcp.available) {
      content = (
        <EmptyPanel
          text={t(mcp.connected ? "settings.mcp.unsupported" : "settings.mcp.unavailable")}
        />
      );
    } else {
      content = loadError ?? <EmptyPanel text={t("common.states.loading")} />;
    }
    return (
      <>
        <SettingsSection title={t("settings.mcp.title")}>{content}</SettingsSection>
        {editor}
      </>
    );
  }

  const unreadable = snapshot.providers.filter((provider) => provider.status === "unreadable");
  const canAdd = !mcp.busy && ready.length > 0;
  const add = () => setSheet({ kind: "editor", server: null });
  const summaryOf = (server: McpServer) => {
    const type =
      server.type === "unknown" ? t("settings.mcp.unknownType") : transportLabel(server.type);
    return server.endpoint ? `${type} · ${server.endpoint}` : type;
  };
  const remove = async (server: McpServer) => {
    const clis = server.cells
      .filter((cell) => cell.state === "enabled" || cell.state === "disabled")
      .map((cell) => mcpProviderLabel(cell.provider))
      .join(", ");
    const confirmed = await confirmDialog({
      title: t("settings.mcp.removeTitle", { name: server.name }),
      message: t("settings.mcp.removeMessage", { name: server.name, clis }),
      confirmLabel: t("settings.mcp.remove"),
      cancelLabel: t("common.actions.cancel"),
      destructive: true,
    });
    if (confirmed) await mcp.remove(server.name);
  };
  // Looked up again on every render, so the sheet follows the host and closes with its server.
  const opened =
    sheet?.kind === "server" ? snapshot.servers.find((server) => server.name === sheet.name) : null;

  let list: ReactNode;
  if (snapshot.servers.length > 0) {
    list = (
      <View style={settingsStyles.card}>
        {snapshot.servers.map((server, index) => (
          <ServerRow
            key={server.name}
            server={server}
            summary={summaryOf(server)}
            separated={index > 0}
            busy={mcp.busy}
            onOpen={() => setSheet({ kind: "server", name: server.name })}
            onEdit={() => setSheet({ kind: "editor", server })}
            onRemove={() => void remove(server)}
          />
        ))}
      </View>
    );
  } else if (ready.length > 0) {
    list = (
      <EmptyPanel text={t("settings.mcp.empty")}>
        <Button size="sm" leftIcon={Plus} onPress={add} disabled={!canAdd}>
          {t("settings.mcp.addTitle")}
        </Button>
      </EmptyPanel>
    );
  } else {
    list = <EmptyPanel text={t("settings.mcp.noProviders")} />;
  }

  return (
    <>
      <SettingsSection
        title={t("settings.mcp.title")}
        info={t("settings.mcp.info")}
        testID="settings-mcp"
        trailing={
          <View style={styles.actions}>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={RotateCw}
              onPress={() => void refresh()}
              disabled={mcp.busy}
              loading={mcp.refreshing}
              accessibilityLabel={t("settings.mcp.refresh")}
              testID="mcp-refresh"
            />
            <Button
              variant="ghost"
              size="sm"
              leftIcon={Plus}
              onPress={add}
              disabled={!canAdd}
              accessibilityLabel={t("settings.mcp.addTitle")}
              testID="mcp-add"
            />
          </View>
        }
      >
        {loadError}
        {unreadable.map((provider) => (
          <Alert
            key={provider.id}
            variant="warning"
            description={t("settings.mcp.unreadable", {
              cli: mcpProviderLabel(provider.id),
              path: provider.configPath,
            })}
            testID={`mcp-unreadable-${provider.id}`}
          />
        ))}
        {list}
      </SettingsSection>
      {opened ? (
        <McpServerSheet
          serverId={serverId}
          server={opened}
          summary={summaryOf(opened)}
          providers={ready}
          busy={mcp.busy}
          onSetEnabled={mcp.setEnabled}
          onEdit={() => setSheet({ kind: "editor", server: opened })}
          onClose={closeSheet}
        />
      ) : null}
      {editor}
    </>
  );
}

function EmptyPanel({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <View style={[settingsStyles.panel, styles.empty]}>
      <Text style={styles.emptyText}>{text}</Text>
      {children}
    </View>
  );
}

function ServerRow({
  server,
  summary,
  separated,
  busy,
  onOpen,
  onEdit,
  onRemove,
}: {
  server: McpServer;
  summary: string;
  separated: boolean;
  busy: boolean;
  onOpen: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const enabledIn = server.cells
    .filter((cell) => cell.state === "enabled")
    .map((cell) => mcpProviderLabel(cell.provider))
    .join(" · ");
  const status = enabledIn || t("settings.mcp.off");
  const differs = server.differs ? t("settings.mcp.differsShort") : null;
  // The row's label hides its text from screen readers, so it carries the state as well.
  const label = [t("settings.mcp.details", { name: server.name }), status, differs, summary]
    .filter(Boolean)
    .join(", ");
  return (
    <Pressable
      style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
        settingsStyles.row,
        separated && settingsStyles.rowBorder,
        styles.row,
        hovered && styles.hovered,
        pressed && styles.pressed,
      ]}
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={`mcp-server-${server.name}`}
    >
      {({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => (
        <>
          <View style={styles.text}>
            <View style={styles.titleLine}>
              <Text style={[settingsStyles.rowTitle, styles.name]} numberOfLines={1}>
                {server.name}
              </Text>
              <Text style={styles.enabledIn} numberOfLines={1}>
                {status}
              </Text>
            </View>
            <Text style={settingsStyles.rowHint} numberOfLines={1}>
              {summary}
            </Text>
            {differs ? <Text style={styles.differs}>{differs}</Text> : null}
          </View>
          <View style={styles.actions}>
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={busy}
                hitSlop={8}
                onPressIn={stopPropagation}
                style={menuButtonStyle}
                accessibilityRole="button"
                accessibilityLabel={t("settings.mcp.menu", { name: server.name })}
                testID={`mcp-menu-${server.name}`}
              >
                {({ hovered: menuHovered, open }) => (
                  <ThemedMoreHorizontal
                    size={ICON_SIZE.sm}
                    uniProps={
                      menuHovered || open ? foregroundIconColorMapping : mutedIconColorMapping
                    }
                  />
                )}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" width={220}>
                <DropdownMenuItem
                  leading={editIcon}
                  disabled={server.type === "unknown"}
                  onSelect={onEdit}
                  testID={`mcp-edit-${server.name}`}
                >
                  {t("settings.mcp.edit")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  destructive
                  leading={removeIcon}
                  onSelect={onRemove}
                  testID={`mcp-remove-${server.name}`}
                >
                  {t("settings.mcp.remove")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <ThemedChevronRight
              size={ICON_SIZE.sm}
              uniProps={hovered ? foregroundIconColorMapping : mutedIconColorMapping}
            />
          </View>
        </>
      )}
    </Pressable>
  );
}

function stopPropagation(event: GestureResponderEvent) {
  event.stopPropagation();
}

function menuButtonStyle({
  pressed,
  hovered,
  open,
}: PressableStateCallbackType & { hovered?: boolean; open?: boolean }) {
  return [styles.menuButton, (hovered || open) && styles.hovered, pressed && styles.pressed];
}

const styles = StyleSheet.create((theme) => ({
  retry: { alignItems: "flex-start", gap: theme.spacing[2] },
  empty: { padding: theme.spacing[4], alignItems: "center", gap: theme.spacing[3] },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  actions: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  row: { gap: theme.spacing[3], minHeight: 56 },
  hovered: { backgroundColor: theme.colors.surface2 },
  pressed: { backgroundColor: theme.colors.surface3 },
  text: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: "row", alignItems: "baseline", gap: theme.spacing[2], minWidth: 0 },
  // The list of CLIs gives way before the name does.
  name: { flexShrink: 0, maxWidth: "70%" },
  enabledIn: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  differs: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
  },
  menuButton: {
    width: 32,
    height: 32,
    borderRadius: theme.borderRadius.lg,
    alignItems: "center",
    justifyContent: "center",
  },
}));
