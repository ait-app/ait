import type { ManagedMcpServer } from "@ait/protocol/messages";
import {
  Boxes,
  Check,
  Cloud,
  Download,
  KeyRound,
  Monitor,
  Plus,
  SearchX,
  Store,
  Terminal,
} from "lucide-react-native";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { SearchField } from "@/components/ui/search-field";
import { settingsStyles } from "@/styles/settings";
import { catalog, categories, type Category, type Plugin } from "./catalog";
import { PluginIcon } from "./plugin-icon";
import { styles } from "./shared";

export type MarketTab = "discover" | "installed";

export function MarketHeader({
  tab,
  count,
  busy,
  scanning,
  onTab,
  onScan,
  onAdd,
}: {
  tab: MarketTab;
  count: number;
  busy: boolean;
  scanning: boolean;
  onTab: (tab: MarketTab) => void;
  onScan: () => void;
  onAdd: () => void;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  return (
    <View style={market.header}>
      <View style={market.tabs}>
        {(["discover", "installed"] as const).map((value) => {
          const active = tab === value;
          const Icon = value === "discover" ? Store : Boxes;
          return (
            <Pressable
              key={value}
              testID={`mcp-${value}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => onTab(value)}
              style={[market.tab, active && market.selectedTab]}
            >
              <Icon
                size={17}
                color={active ? theme.colors.foreground : theme.colors.foregroundMuted}
              />
              <Text style={[market.tabText, active && market.active]}>
                {t(`settings.mcp.market.${value}`)}
              </Text>
              {value === "installed" ? <Text style={market.count}>{count}</Text> : null}
            </Pressable>
          );
        })}
      </View>
      <View style={styles.actions}>
        <Button
          size="sm"
          variant="outline"
          leftIcon={Download}
          onPress={onScan}
          loading={scanning}
          disabled={busy}
          testID="mcp-scan"
        >
          {t("settings.mcp.scan")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          leftIcon={Plus}
          onPress={onAdd}
          disabled={busy}
          testID="mcp-add"
        >
          {t("settings.mcp.market.custom")}
        </Button>
      </View>
    </View>
  );
}

export interface MarketFilter {
  search: string;
  category: Category;
}
export const defaultFilter: MarketFilter = { search: "", category: "all" };

export function Marketplace({
  servers,
  filter,
  onFilter,
  onSelect,
  busy,
}: {
  servers: ManagedMcpServer[];
  filter: MarketFilter;
  onFilter: (filter: MarketFilter) => void;
  onSelect: (plugin: Plugin, installed?: ManagedMcpServer) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const [width, setWidth] = useState(0);
  const [revision, setRevision] = useState(0);
  const columns = width >= 864 ? 3 : width >= 548 ? 2 : 1;
  const cardWidth = Math.floor((width - (columns - 1) * theme.spacing[3]) / columns);
  const { search, category } = filter;
  const query = search.trim().toLowerCase();
  const matches = catalog.filter((plugin) => {
    if (category !== "all" && category !== plugin.category) return false;
    const description = t(`settings.mcp.market.descriptions.${plugin.id}`);
    return [plugin.name, plugin.label, plugin.publisher, description].some((s) =>
      s.toLowerCase().includes(query),
    );
  });
  return (
    <View style={market.body}>
      <View style={market.filters}>
        <View style={market.search}>
          <SearchField
            key={revision}
            value={search}
            onChangeText={(value) => onFilter({ ...filter, search: value })}
            placeholder={t("settings.mcp.market.search")}
            clearAccessibilityLabel={t("settings.mcp.market.clear")}
            testID="mcp-market-search"
          />
        </View>
        <View style={[styles.actions, market.categories]}>
          {categories.map((value) => (
            <Button
              key={value}
              testID={`mcp-category-${value}`}
              style={width < 420 ? market.compactCategory : undefined}
              size="sm"
              variant={value === category ? "secondary" : "ghost"}
              accessibilityState={{ selected: value === category }}
              onPress={() => onFilter({ ...filter, category: value })}
            >
              {t(`settings.mcp.market.${value}`)}
            </Button>
          ))}
        </View>
      </View>
      <View style={market.grid} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
        {matches.map((plugin) => {
          const installed = servers.find((server) => server.pluginId === plugin.id);
          const connection =
            plugin.config.type === "stdio" ? "local" : plugin.id === "figma" ? "desktop" : "remote";
          const Icon =
            connection === "local" ? Terminal : connection === "desktop" ? Monitor : Cloud;
          const action = installed
            ? t("settings.mcp.market.manage")
            : t("settings.mcp.market.install");
          const description = t(`settings.mcp.market.descriptions.${plugin.id}`);
          const needsKey = plugin.credential && !plugin.credential.optional;
          return (
            <Pressable
              key={plugin.id}
              accessibilityLabel={[
                plugin.label,
                description,
                t(`settings.mcp.market.${connection}`),
                needsKey && !installed && t("settings.mcp.market.keyRequired"),
                action,
              ]
                .filter(Boolean)
                .join(" · ")}
              accessibilityRole="button"
              disabled={busy}
              testID={`mcp-plugin-${plugin.id}`}
              onPress={() => onSelect(plugin, installed)}
              style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
                settingsStyles.panel,
                market.card,
                { width: cardWidth || "100%" },
                (pressed || hovered) && market.hover,
              ]}
            >
              <View style={market.brand}>
                <PluginIcon id={plugin.id} />
                <View style={styles.field}>
                  <Text style={market.title}>{plugin.label}</Text>
                  <Text style={market.publisher}>{plugin.publisher}</Text>
                </View>
              </View>
              <Text style={market.description}>{description}</Text>
              <View style={market.footer}>
                <View style={market.meta}>
                  <Icon color={theme.colors.foregroundMuted} size={14} />
                  <Text style={market.small}>{t(`settings.mcp.market.${connection}`)}</Text>
                  {needsKey && !installed ? (
                    <KeyRound size={12} color={theme.colors.foregroundMuted} />
                  ) : null}
                </View>
                <View style={[market.pill, installed && market.installed]}>
                  {installed ? (
                    <Check size={14} color={theme.colors.statusSuccess} />
                  ) : (
                    <Plus size={14} color={theme.colors.foreground} />
                  )}
                  <Text style={[market.action, installed && market.success]}>{action}</Text>
                </View>
              </View>
            </Pressable>
          );
        })}
      </View>
      {!matches.length ? (
        <View style={market.empty}>
          <SearchX size={26} color={theme.colors.foregroundMuted} />
          <Text style={settingsStyles.rowTitle}>{t("settings.mcp.market.noMatches")}</Text>
          <Button
            size="sm"
            variant="outline"
            testID="mcp-market-reset"
            onPress={() => {
              onFilter(defaultFilter);
              setRevision((v) => v + 1);
            }}
          >
            {t("settings.mcp.market.reset")}
          </Button>
        </View>
      ) : null}
    </View>
  );
}

const market = StyleSheet.create((theme) => ({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: theme.spacing[3],
    rowGap: theme.spacing[6],
    flexWrap: "wrap",
    paddingBottom: theme.spacing[3],
    marginBottom: theme.spacing[4],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  tabs: {
    maxWidth: "100%",
    flexDirection: "row",
    gap: theme.spacing[6],
    alignItems: "center",
    flexWrap: "wrap",
  },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
    marginBottom: -theme.spacing[3],
    paddingBottom: theme.spacing[4],
  },
  selectedTab: { borderBottomColor: theme.colors.foreground },
  tabText: {
    fontSize: theme.fontSize.lg,
    color: theme.colors.foregroundMuted,
    fontWeight: theme.fontWeight.medium,
  },
  active: { color: theme.colors.foreground, fontWeight: theme.fontWeight.semibold },
  count: {
    color: theme.colors.foregroundMuted,
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing[1.5],
    paddingVertical: theme.spacing[0.5],
    fontSize: theme.fontSize.sm,
  },
  body: { gap: theme.spacing[4] },
  filters: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  search: { flexDirection: "row", flexGrow: 1, flexBasis: 240, minWidth: 0 },
  categories: { maxWidth: "100%", columnGap: theme.spacing[1] },
  compactCategory: { paddingHorizontal: theme.spacing[1.5] },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[3] },
  card: { padding: theme.spacing[4], gap: theme.spacing[3], borderRadius: theme.borderRadius.xl },
  brand: { flexDirection: "row", alignItems: "center", gap: theme.spacing[3] },
  hover: { backgroundColor: theme.colors.surface2, borderColor: theme.colors.foregroundMuted },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.semibold,
  },
  publisher: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    marginTop: theme.spacing[0.5],
  },
  small: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted, flexShrink: 1 },
  description: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    lineHeight: theme.fontSize.base * 1.45,
    flexGrow: 1,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  meta: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1.5], flexShrink: 1 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    backgroundColor: theme.colors.surface3,
    borderRadius: theme.borderRadius.xl,
    paddingVertical: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[3],
  },
  action: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.semibold,
  },
  installed: { backgroundColor: theme.colors.surface2 },
  success: { color: theme.colors.statusSuccess },
  empty: { alignItems: "center", gap: theme.spacing[3], paddingVertical: theme.spacing[6] },
}));
