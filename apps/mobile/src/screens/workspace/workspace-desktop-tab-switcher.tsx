import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Combobox, ComboboxItem, type ComboboxProps } from "@/components/ui/combobox";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { WorkspaceTabCountBadge } from "./workspace-tab-count-badge";
import { WorkspaceTabIcon } from "./workspace-tab-icon";
import type { WorkspaceTabPresentation } from "./workspace-tab-presentation";

interface SwitcherTab {
  tab: { tabId: string };
  presentation: WorkspaceTabPresentation;
  isActive: boolean;
}

type RenderOption = NonNullable<ComboboxProps["renderOption"]>;

function TabOption({
  option,
  active,
  selected,
  onPress,
  presentation,
}: Parameters<RenderOption>[0] & { presentation: WorkspaceTabPresentation }) {
  const ref = useRef<View>(null);
  useLayoutEffect(() => {
    if (active && typeof HTMLElement !== "undefined" && ref.current instanceof HTMLElement) {
      ref.current.scrollIntoView({ block: "nearest" });
    }
  }, [active]);
  return (
    <View ref={ref}>
      <ComboboxItem
        label={option.label}
        labelLines={0}
        description={option.description}
        descriptionBelow
        active={active}
        selected={selected}
        onPress={onPress}
        leadingSlot={
          <WorkspaceTabIcon
            presentation={presentation}
            active={selected || active}
            backdrop={active ? "surface1" : "surface0"}
          />
        }
      />
    </View>
  );
}

export function WorkspaceDesktopTabSwitcher({
  tabs,
  labels,
  onNavigateTab,
}: {
  tabs: readonly SwitcherTab[];
  labels: readonly { label: string }[];
  onNavigateTab: (id: string) => void;
}) {
  const { t } = useTranslation();
  const anchor = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const options = useMemo(
    () =>
      open
        ? tabs.map(({ tab, presentation }, index) => ({
            id: tab.tabId,
            label: labels[index].label,
            description: presentation.subtitle,
          }))
        : [],
    [open, tabs, labels],
  );
  const byId = useMemo(
    () => new Map(options.map((option, index) => [option.id, tabs[index].presentation])),
    [options, tabs],
  );
  const renderOption = useCallback<RenderOption>(
    (props) => <TabOption {...props} presentation={byId.get(props.option.id)!} />,
    [byId],
  );
  const show = useCallback(() => setOpen(true), []);
  return (
    <>
      <View ref={anchor} collapsable={false}>
        <ToolbarButton
          label={t("workspace.tabs.switcher.trigger", { count: tabs.length })}
          testID="workspace-desktop-tab-switcher"
          selected={open}
          onPress={show}
        >
          <WorkspaceTabCountBadge count={tabs.length} />
        </ToolbarButton>
      </View>
      {open && (
        <Combobox
          open
          anchorRef={anchor}
          onOpenChange={setOpen}
          desktopPlacement="bottom-end"
          desktopMinWidth={352}
          desktopLockWidth
          options={options}
          value={tabs.find((item) => item.isActive)?.tab.tabId ?? ""}
          onSelect={onNavigateTab}
          renderOption={renderOption}
          searchPlaceholder={t("workspace.tabs.switcher.searchPlaceholder")}
          header={{
            title: t("workspace.tabs.switcher.title"),
            actions: <WorkspaceTabCountBadge count={tabs.length} />,
          }}
          footer={
            <Text style={styles.hint}>
              ↑ ↓　{t("common.actions.select")}　　Enter　{t("workspace.tabs.switcher.title")}
              　　Esc　{t("common.actions.close")}
            </Text>
          }
        />
      )}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  hint: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
