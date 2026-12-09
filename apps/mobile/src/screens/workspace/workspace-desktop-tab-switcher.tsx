import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react-native";
import {
  Combobox,
  ComboboxItem,
  type ComboboxOption,
  type ComboboxProps,
} from "@/components/ui/combobox";
import { Shortcut } from "@/components/ui/shortcut";
import { foregroundIconColorMapping, mutedIconColorMapping } from "@/components/ui/icon-color";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { getIsElectronRuntime } from "@/constants/layout";
import { isNative, isWeb } from "@/constants/platform";
import { useKeyboardShortcutOverrides } from "@/hooks/use-keyboard-shortcut-overrides";
import { useKeyboardShortcutsAvailable } from "@/keyboard/availability";
import {
  buildEffectiveBindings,
  matchesShortcutForAction,
  resolveShortcutKeysForAction,
} from "@/keyboard/keyboard-shortcuts";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { getShortcutOs } from "@/utils/shortcut-platform";
import { WorkspaceTabCountBadge } from "./workspace-tab-count-badge";
import { WorkspaceTabIcon } from "./workspace-tab-icon";
import type { WorkspaceTabPresentation } from "./workspace-tab-presentation";

// Wide enough for the four key hints to share one line in English and Chinese, even with the web
// build's Alt+Shift+W.
const SWITCHER_MIN_WIDTH = 400;

const ThemedX = withUnistyles(X);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);

/** While the list is open, the keys that close the current tab close the highlighted row's. */
const CLOSE_TAB_SHORTCUT = "workspace-tab-close-current";

// Pressing × must leave focus in the search field, so typing and the list keys keep working once
// the row the button sat on is gone.
const keepSearchFocus = isWeb
  ? ({ onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault() } as object)
  : undefined;

interface SwitcherTab {
  tab: { tabId: string };
  presentation: WorkspaceTabPresentation;
  isActive: boolean;
  isClosingTab: boolean;
}

type RenderOption = NonNullable<ComboboxProps["renderOption"]>;

function KeyHint({
  testID,
  keys,
  label,
}: {
  testID: string;
  keys: ShortcutKey[][];
  label: string;
}) {
  return (
    <View style={styles.hint} testID={testID}>
      {keys.map((combo) => (
        <Shortcut key={combo.join("+")} keys={combo} />
      ))}
      <Text style={styles.hintLabel} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

function useCloseTabShortcut() {
  const { overrides } = useKeyboardShortcutOverrides();
  const shortcutsAvailable = useKeyboardShortcutsAvailable();
  const shortcutOs = getShortcutOs();
  const isDesktop = getIsElectronRuntime();
  return useMemo(() => {
    const platform = { isMac: shortcutOs === "mac", isDesktop };
    const bindings = buildEffectiveBindings(overrides);
    const keys = resolveShortcutKeysForAction(CLOSE_TAB_SHORTCUT, overrides, platform);
    return {
      // Only a single keystroke reaches the list; a chord's first steps would go elsewhere.
      chord: shortcutsAvailable && keys?.length === 1 ? keys : null,
      matches: (event: KeyboardEvent) =>
        matchesShortcutForAction(event, CLOSE_TAB_SHORTCUT, platform, bindings),
    };
  }, [isDesktop, overrides, shortcutOs, shortcutsAvailable]);
}

function TabCloseButton({
  label,
  closing,
  onClose,
}: {
  label: string;
  closing: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Pressable
      {...keepSearchFocus}
      testID="workspace-tab-switcher-close"
      accessibilityRole="button"
      accessibilityLabel={t("workspace.tabs.switcher.closeTab", { label })}
      disabled={closing}
      onPress={onClose}
      style={styles.closeButton}
    >
      {({ hovered = false, pressed }: PressableStateCallbackType & { hovered?: boolean }) => {
        const uniProps = hovered || pressed ? foregroundIconColorMapping : mutedIconColorMapping;
        return closing ? (
          <ThemedLoadingSpinner size={12} uniProps={uniProps} />
        ) : (
          <ThemedX size={12} uniProps={uniProps} />
        );
      }}
    </Pressable>
  );
}

function TabOption({
  option,
  active,
  selected,
  onPress,
  item,
  onClose,
}: Parameters<RenderOption>[0] & { item: SwitcherTab; onClose: (tabId: string) => void }) {
  const ref = useRef<View>(null);
  const [hovered, setHovered] = useState(false);
  useLayoutEffect(() => {
    if (active && typeof HTMLElement !== "undefined" && ref.current instanceof HTMLElement) {
      ref.current.scrollIntoView({ block: "nearest" });
    }
  }, [active]);
  const handlePointerEnter = useCallback(() => setHovered(true), []);
  const handlePointerLeave = useCallback(() => setHovered(false), []);
  const handleClose = useCallback(() => onClose(option.id), [onClose, option.id]);
  const closing = item.isClosingTab;
  // Touch screens have no hover, so there the control stays in reach, as on the tab strip.
  const showClose = item.presentation.showCloseButton && (hovered || active || closing || isNative);
  return (
    <View
      ref={ref}
      style={styles.option}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
    >
      <ComboboxItem
        label={option.label}
        labelLines={0}
        description={option.description}
        descriptionBelow
        // The row keeps its hover fill while the pointer is on × above it.
        active={active || hovered}
        selected={selected}
        onPress={onPress}
        leadingSlot={
          <WorkspaceTabIcon
            presentation={item.presentation}
            active={selected || active}
            backdrop={active ? "surface1" : "surface0"}
          />
        }
        // Every row reserves the room × takes, so showing it never moves the label or resizes the
        // row.
        trailingSlot={<View style={styles.closeSlot} />}
      />
      {showClose ? (
        // A button cannot sit inside the row's button, so × lies over the reserved slot instead.
        <View pointerEvents="box-none" style={styles.closeOverlay}>
          <View style={styles.closeSlot}>
            <TabCloseButton label={option.label} closing={closing} onClose={handleClose} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

function SwitcherHints({ closeChord }: { closeChord: ShortcutKey[][] | null }) {
  const { t } = useTranslation();
  return (
    <View style={styles.hints} testID="workspace-tab-switcher-hints">
      <View style={styles.hintGroup}>
        <KeyHint
          testID="workspace-tab-switcher-hint-select"
          keys={[["Up"], ["Down"]]}
          label={t("common.actions.select")}
        />
        <KeyHint
          testID="workspace-tab-switcher-hint-switch"
          keys={[["Enter"]]}
          label={t("workspace.tabs.switcher.switchHint")}
        />
      </View>
      <View style={styles.hintGroup}>
        {closeChord ? (
          <KeyHint
            testID="workspace-tab-switcher-hint-close"
            keys={closeChord}
            label={t("workspace.tabs.switcher.closeHint")}
          />
        ) : null}
        <KeyHint
          testID="workspace-tab-switcher-hint-dismiss"
          keys={[["Esc"]]}
          label={t("common.actions.close")}
        />
      </View>
    </View>
  );
}

interface TabSwitcherListProps {
  anchor: React.RefObject<View | null>;
  tabs: readonly SwitcherTab[];
  labels: readonly { label: string }[];
  onOpenChange: (open: boolean) => void;
  onNavigateTab: (id: string) => void;
  onCloseTab: (id: string) => Promise<void> | void;
}

function TabSwitcherList({
  anchor,
  tabs,
  labels,
  onOpenChange,
  onNavigateTab,
  onCloseTab,
}: TabSwitcherListProps) {
  const { t } = useTranslation();
  const closeShortcut = useCloseTabShortcut();
  const shortcutsAvailable = useKeyboardShortcutsAvailable();
  const options = useMemo(
    () =>
      tabs.map(({ tab, presentation }, index) => ({
        id: tab.tabId,
        label: labels[index].label,
        description: presentation.subtitle,
      })),
    [tabs, labels],
  );
  const byId = useMemo(() => new Map(tabs.map((item) => [item.tab.tabId, item])), [tabs]);
  const closeTab = useCallback(
    (tabId: string) => {
      const item = byId.get(tabId);
      if (!item?.presentation.showCloseButton || item.isClosingTab) return;
      void onCloseTab(tabId);
    },
    [byId, onCloseTab],
  );
  const renderOption = useCallback<RenderOption>(
    (props) => <TabOption {...props} item={byId.get(props.option.id)!} onClose={closeTab} />,
    [byId, closeTab],
  );
  const handleKeyDown = useCallback(
    (event: KeyboardEvent, activeOption: ComboboxOption | null) => {
      if (!closeShortcut.matches(event)) return false;
      // Claim the keys even with nothing to close, so they never close the tab behind the list.
      event.preventDefault();
      if (activeOption) closeTab(activeOption.id);
      return true;
    },
    [closeShortcut, closeTab],
  );
  return (
    <Combobox
      open
      anchorRef={anchor}
      onOpenChange={onOpenChange}
      desktopPlacement="bottom-end"
      desktopMinWidth={SWITCHER_MIN_WIDTH}
      desktopLockWidth
      keepActiveIndexOnOptionsChange
      onDesktopKeyDown={handleKeyDown}
      options={options}
      value={tabs.find((item) => item.isActive)?.tab.tabId ?? ""}
      onSelect={onNavigateTab}
      renderOption={renderOption}
      searchPlaceholder={t("workspace.tabs.switcher.searchPlaceholder")}
      footer={shortcutsAvailable ? <SwitcherHints closeChord={closeShortcut.chord} /> : null}
    />
  );
}

export function WorkspaceDesktopTabSwitcher({
  tabs,
  labels,
  onNavigateTab,
  onCloseTab,
}: {
  tabs: readonly SwitcherTab[];
  labels: readonly { label: string }[];
  onNavigateTab: (id: string) => void;
  onCloseTab: (id: string) => Promise<void> | void;
}) {
  const { t } = useTranslation();
  const anchor = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const hasTabs = tabs.length > 0;
  // Closing the last tab leaves nothing to list, so the list goes with it.
  useEffect(() => {
    if (open && !hasTabs) setOpen(false);
  }, [hasTabs, open]);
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
      {open && hasTabs ? (
        <TabSwitcherList
          anchor={anchor}
          tabs={tabs}
          labels={labels}
          onOpenChange={setOpen}
          onNavigateTab={onNavigateTab}
          onCloseTab={onCloseTab}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  option: {
    position: "relative",
  },
  // Same box as the close button on the tab strip.
  closeSlot: {
    width: 18,
    height: 18,
  },
  // Covers the row's reserved slot: `ComboboxItem` ends its row with the trailing slot, inset by
  // its horizontal padding, plus the margins a native row adds.
  closeOverlay: {
    position: "absolute",
    top: 0,
    right: theme.spacing[3] + (isWeb ? 0 : theme.spacing[1]),
    bottom: isWeb ? 0 : theme.spacing[1],
    justifyContent: "center",
  },
  closeButton: {
    width: 18,
    height: 18,
    borderRadius: theme.borderRadius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  // Two groups, so that when a line is too narrow (a longer language, a larger interface font) the
  // hints break between moving and closing instead of leaving one hint alone on a line.
  hints: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.spacing[3],
    rowGap: theme.spacing[1],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  hintGroup: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.spacing[3],
    rowGap: theme.spacing[1],
  },
  hint: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  hintLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
