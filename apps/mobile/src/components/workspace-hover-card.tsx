import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
  type ReactElement,
  type ReactNode,
} from "react";
import { Dimensions, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  Check,
  Copy,
  ExternalLink,
  FileDiff,
  Folder,
  GitBranch,
  Server,
} from "lucide-react-native";
import { getForgePresentation, normalizeForge } from "@/git/forge";
import { ForgeBrandIcon } from "@/git/forge-icon";
import { DiffStat } from "@/components/diff-stat";
import { Pressable } from "react-native";
import type {
  GestureResponderEvent,
  PressableStateCallbackType,
  StyleProp,
  ViewStyle,
} from "react-native";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import type { PrHint } from "@/git/use-pr-status-query";
import { openExternalUrl } from "@/utils/open-external-url";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
import { PullRequestStateIcon } from "@/git/pull-request-state-icon";
import { useHoverSafeZone } from "@/hooks/use-hover-safe-zone";
import { useIsCompactFormFactor } from "@/constants/layout";
import { FloatingSurface } from "@/components/ui/floating";
import { HoverCardPortal } from "@/components/ui/hover-card";
import { useOverlayLayer } from "@/lib/overlay-root";
import { isWeb } from "@/constants/platform";
import { useHosts } from "@/runtime/host-runtime";
import {
  COUNTED_CHECK_PRESENTATIONS,
  countCheckPresentations,
  type CountedCheckPresentation,
} from "@/git/check-presentation";
import { formatCheckPresentationCountsLabel } from "@/git/check-presentation-copy";
import { CheckPresentationIcon, getCheckPresentationTone } from "@/git/check-presentation.view";
import { buildForgeChecksUrl } from "@/git/forge-url";
import { measureElement } from "@/components/ui/menu/menu-anchor";
import { foregroundIconColorMapping, mutedIconColorMapping } from "@/components/ui/icon-color";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function computeHoverCardPosition({
  triggerRect,
  contentSize,
  displayArea,
  offset,
}: {
  triggerRect: Rect;
  contentSize: { width: number; height: number };
  displayArea: Rect;
  offset: number;
}): { x: number; y: number } {
  let x = triggerRect.x + triggerRect.width + offset;
  let y = triggerRect.y;

  // If it overflows right, try left
  if (x + contentSize.width > displayArea.width - 8) {
    x = triggerRect.x - contentSize.width - offset;
  }

  // Constrain to screen
  const padding = 8;
  x = Math.max(padding, Math.min(displayArea.width - contentSize.width - padding, x));
  y = Math.max(
    displayArea.y + padding,
    Math.min(displayArea.y + displayArea.height - contentSize.height - padding, y),
  );

  return { x, y };
}

const HOVER_GRACE_MS = 100;
const HOVER_CARD_WIDTH = 260;
// Moving between rows slides the one open card to the new row instead of closing it and opening
// another, which read as a flicker: two cards briefly stacked, the new one fading in from nothing.
const CARD_MOVE_TRANSITION = {
  transitionProperty: "top, left",
  transitionDuration: "160ms",
  transitionTimingFunction: "cubic-bezier(0.2, 0, 0, 1)",
} as const;
const CARD_CONTENT_SWAP_MS = 120;

interface HoverCardTarget {
  id: string;
  workspace: SidebarWorkspaceEntry;
  triggerRef: React.RefObject<View | null>;
}

interface WorkspaceHoverCardGroupApi {
  enter: (target: HoverCardTarget) => void;
  leave: (id: string) => void;
  update: (id: string, workspace: SidebarWorkspaceEntry) => void;
  close: (id: string) => void;
}

const WorkspaceHoverCardGroupContext = createContext<WorkspaceHoverCardGroupApi | null>(null);

/**
 * Rows inside one group share a single hover card. While it is open, hovering another row moves the
 * card there and swaps its content, rather than closing one card and opening the next.
 */
export function WorkspaceHoverCardGroup({ children }: PropsWithChildren): ReactNode {
  if (!isWeb) return children;
  return <WorkspaceHoverCardGroupWeb>{children}</WorkspaceHoverCardGroupWeb>;
}

function WorkspaceHoverCardGroupWeb({ children }: PropsWithChildren): ReactElement {
  const [active, setActive] = useState<HoverCardTarget | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const activeTriggerRef = useRef<View | null>(null);
  const contentRef = useRef<View>(null);
  const graceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearGraceTimer = useCallback(() => {
    if (graceTimerRef.current) {
      clearTimeout(graceTimerRef.current);
      graceTimerRef.current = null;
    }
  }, []);

  const closeNow = useCallback(() => {
    clearGraceTimer();
    activeIdRef.current = null;
    activeTriggerRef.current = null;
    setActive(null);
  }, [clearGraceTimer]);

  const scheduleClose = useCallback(() => {
    if (graceTimerRef.current) return;
    graceTimerRef.current = setTimeout(() => {
      graceTimerRef.current = null;
      closeNow();
    }, HOVER_GRACE_MS);
  }, [closeNow]);

  const api = useMemo<WorkspaceHoverCardGroupApi>(
    () => ({
      enter: (target) => {
        clearGraceTimer();
        activeIdRef.current = target.id;
        activeTriggerRef.current = target.triggerRef.current;
        setActive(target);
      },
      leave: (id) => {
        if (activeIdRef.current === id) scheduleClose();
      },
      update: (id, workspace) => {
        setActive((current) =>
          current && current.id === id && current.workspace !== workspace
            ? { ...current, workspace }
            : current,
        );
      },
      close: (id) => {
        if (activeIdRef.current === id) closeNow();
      },
    }),
    [clearGraceTimer, closeNow, scheduleClose],
  );

  // While open, the safe zone covers the active row + content + the bridge between them. Close
  // only fires when the pointer leaves the safe zone; re-entering it cancels the pending close.
  useHoverSafeZone({
    enabled: active !== null,
    triggerRef: activeTriggerRef,
    contentRef,
    onEnterSafeZone: clearGraceTimer,
    onLeaveSafeZone: scheduleClose,
  });

  useEffect(() => clearGraceTimer, [clearGraceTimer]);

  // The card is the rows' sibling, not a child: React reports the pointer entering and leaving by
  // its own tree, so a card portaled from inside a row would count as part of that row.
  return (
    <WorkspaceHoverCardGroupContext.Provider value={api}>
      {children}
      {active ? <WorkspaceHoverCardContent target={active} contentRef={contentRef} /> : null}
    </WorkspaceHoverCardGroupContext.Provider>
  );
}

interface WorkspaceHoverCardProps {
  workspace: SidebarWorkspaceEntry;
  disabled?: boolean;
}

export function WorkspaceHoverCard({
  workspace,
  disabled = false,
  children,
}: PropsWithChildren<WorkspaceHoverCardProps>): ReactNode {
  const isCompact = useIsCompactFormFactor();

  if (!isWeb || isCompact) {
    return children;
  }

  return (
    <WorkspaceHoverCardDesktop workspace={workspace} disabled={disabled}>
      {children}
    </WorkspaceHoverCardDesktop>
  );
}

function WorkspaceHoverCardDesktop(
  props: PropsWithChildren<WorkspaceHoverCardProps>,
): ReactElement {
  const group = useContext(WorkspaceHoverCardGroupContext);
  // A row outside any group still gets a card: it is a group of one.
  if (!group) {
    return (
      <WorkspaceHoverCardGroupWeb>
        <WorkspaceHoverCardTrigger {...props} />
      </WorkspaceHoverCardGroupWeb>
    );
  }
  return <WorkspaceHoverCardTrigger {...props} />;
}

function WorkspaceHoverCardTrigger({
  workspace,
  disabled = false,
  children,
}: PropsWithChildren<WorkspaceHoverCardProps>): ReactElement {
  const group = useContext(WorkspaceHoverCardGroupContext);
  const id = useId();
  const triggerRef = useRef<View>(null);
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;

  const handleTriggerEnter = useCallback(() => {
    if (!disabled) {
      group?.enter({ id, workspace: workspaceRef.current, triggerRef });
    }
  }, [disabled, group, id]);

  const handleTriggerLeave = useCallback(() => {
    group?.leave(id);
  }, [group, id]);

  useEffect(() => {
    group?.update(id, workspace);
  }, [group, id, workspace]);

  // Close while another row interaction owns attention.
  useEffect(() => {
    if (disabled) group?.close(id);
  }, [disabled, group, id]);

  useEffect(() => () => group?.close(id), [group, id]);

  return (
    <View
      ref={triggerRef}
      collapsable={false}
      onPointerEnter={handleTriggerEnter}
      onPointerLeave={handleTriggerLeave}
    >
      {children}
    </View>
  );
}

function WorkspaceHoverCardContent({
  target,
  contentRef,
}: {
  target: HoverCardTarget;
  contentRef: React.RefObject<View | null>;
}): ReactElement | null {
  const { t } = useTranslation();
  const { workspace } = target;
  const { prHint } = workspace;
  const layer = useOverlayLayer("floating");
  const [triggerRect, setTriggerRect] = useState<Rect | null>(null);
  const [contentSize, setContentSize] = useState<{ width: number; height: number } | null>(null);
  const [animateMoves, setAnimateMoves] = useState(false);
  const firstTargetIdRef = useRef(target.id);

  // Measure the row each time the card moves to a new one — same pattern as tooltip.tsx.
  useEffect(() => {
    const trigger = target.triggerRef.current;
    if (!trigger) return;

    let cancelled = false;
    void measureElement(trigger).then((rect) => {
      if (!cancelled) setTriggerRect(rect);
    });

    return () => {
      cancelled = true;
    };
  }, [target.id, target.triggerRef]);

  const position = useMemo(() => {
    if (!triggerRect || !contentSize) return null;
    const { width: screenWidth, height: screenHeight } = Dimensions.get("window");
    return computeHoverCardPosition({
      triggerRect,
      contentSize,
      displayArea: { x: 0, y: 0, width: screenWidth, height: screenHeight },
      offset: 4,
    });
  }, [triggerRect, contentSize]);

  // The first placement jumps into place; every later move (another row, a taller card) glides.
  const placed = position !== null;
  useEffect(() => {
    if (!placed || animateMoves) return;
    const frame = requestAnimationFrame(() => setAnimateMoves(true));
    return () => cancelAnimationFrame(frame);
  }, [placed, animateMoves]);

  const handleLayout = useCallback(
    (event: { nativeEvent: { layout: { width: number; height: number } } }) => {
      const { width, height } = event.nativeEvent.layout;
      setContentSize((current) =>
        current && current.width === width && current.height === height
          ? current
          : { width, height },
      );
    },
    [],
  );

  const frameStyle = useMemo(
    () => ({
      position: "absolute" as const,
      top: position?.y ?? -9999,
      left: position?.x ?? -9999,
      ...(animateMoves ? CARD_MOVE_TRANSITION : null),
    }),
    [position?.x, position?.y, animateMoves],
  );

  // The card's own fade covers its first content; content it switches to fades in briefly as the
  // card moves, so the swap reads as one motion.
  const isSwitchedContent = target.id !== firstTargetIdRef.current;

  return (
    <HoverCardPortal layer={layer}>
      <FloatingSurface
        ref={contentRef}
        entering={FadeIn.duration(80)}
        exiting={FadeOut.duration(80)}
        collapsable={false}
        onLayout={handleLayout}
        accessibilityRole="menu"
        accessibilityLabel={t("workspace.hoverCard.scriptsAccessibility")}
        testID="workspace-hover-card"
        style={styles.card}
        frameStyle={frameStyle}
      >
        <Animated.View
          key={target.id}
          entering={isSwitchedContent ? FadeIn.duration(CARD_CONTENT_SWAP_MS) : undefined}
        >
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle} testID="hover-card-workspace-name">
              {workspace.name}
            </Text>
          </View>
          {prHint ? <PrBadge hint={prHint} style={styles.cardInfoRow} /> : null}
          {workspace.diffStat ? (
            <View style={styles.cardInfoRow}>
              <ThemedFileDiff size={12} uniProps={mutedIconColorMapping} />
              <DiffStat
                additions={workspace.diffStat.additions}
                deletions={workspace.diffStat.deletions}
              />
            </View>
          ) : null}
          <HostRow serverId={workspace.serverId} />
          {workspace.currentBranch ? (
            <CopyableInfoRow
              icon={ThemedGitBranch}
              value={workspace.currentBranch}
              copyValue={workspace.currentBranch}
              copyLabel={t("workspace.hoverCard.copyBranchName")}
              testID="hover-card-workspace-branch"
            />
          ) : null}
          {workspace.workspaceDirectoryLabel ? (
            <CopyableInfoRow
              icon={ThemedFolder}
              value={workspace.workspaceDirectoryLabel}
              copyValue={workspace.workspaceDirectory}
              copyLabel={t("workspace.hoverCard.copyPath")}
              testID="hover-card-workspace-cwd"
            />
          ) : null}
          {prHint?.checks && prHint.checks.length > 0 ? (
            <>
              <View style={styles.separator} />
              <ChecksSummaryPressable
                checks={prHint.checks}
                url={prHint.url}
                forge={prHint.forge}
              />
            </>
          ) : null}
        </Animated.View>
      </FloatingSurface>
    </HoverCardPortal>
  );
}

const ThemedGitBranch = withUnistyles(GitBranch);
const ThemedFolder = withUnistyles(Folder);
const ThemedServer = withUnistyles(Server);
const ThemedFileDiff = withUnistyles(FileDiff);

type CardInfoIcon = React.ComponentType<React.ComponentProps<typeof ThemedGitBranch>>;

function HostRow({ serverId }: { serverId: string }): ReactElement | null {
  const hosts = useHosts();
  const host = hosts.find((h) => h.serverId === serverId);
  const label = host?.label?.trim() || serverId;

  return <InfoRow icon={ThemedServer} value={label} testID="hover-card-workspace-host" />;
}

const ThemedExternalLink = withUnistyles(ExternalLink);
const ThemedCopy = withUnistyles(Copy);
const ThemedCheck = withUnistyles(Check);

function InfoRow({
  icon: Icon,
  value,
  testID,
}: {
  icon: CardInfoIcon;
  value: string;
  testID: string;
}) {
  return (
    <View style={styles.cardInfoRow}>
      <Icon size={12} uniProps={mutedIconColorMapping} />
      <Text style={styles.cardInfoText} numberOfLines={1} testID={testID}>
        {value}
      </Text>
    </View>
  );
}

function renderChecksSummaryForgeIcon(
  icon: string,
  iconUniProps: typeof foregroundIconColorMapping,
) {
  return <ForgeBrandIcon iconKind={icon} size={12} uniProps={iconUniProps} />;
}

function CopyableInfoRow({
  icon: Icon,
  value,
  copyValue,
  copyLabel,
  testID,
}: {
  icon: CardInfoIcon;
  value: string;
  copyValue: string;
  copyLabel: string;
  testID: string;
}) {
  const [isHovered, setIsHovered] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copiedResetRef.current) clearTimeout(copiedResetRef.current);
    },
    [],
  );

  const handlePressIn = useCallback((event: GestureResponderEvent) => {
    event.stopPropagation();
  }, []);

  const handlePress = useCallback(() => {
    void copyToClipboard(copyValue);
    setCopied(true);
    if (copiedResetRef.current) clearTimeout(copiedResetRef.current);
    copiedResetRef.current = setTimeout(() => {
      copiedResetRef.current = null;
      setCopied(false);
    }, 2000);
  }, [copyValue]);

  const handleHoverIn = useCallback(() => setIsHovered(true), []);
  const handleHoverOut = useCallback(() => setIsHovered(false), []);

  let iconUniProps = mutedIconColorMapping;
  if (copied || isHovered) {
    iconUniProps = foregroundIconColorMapping;
  }
  const textStyle =
    copied || isHovered ? [styles.cardInfoText, styles.cardInfoTextHovered] : styles.cardInfoText;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={copyLabel}
      style={styles.cardInfoRow}
      hitSlop={4}
      onPressIn={handlePressIn}
      onPress={handlePress}
      onHoverIn={handleHoverIn}
      onHoverOut={handleHoverOut}
    >
      {(() => {
        if (copied) {
          return <ThemedCheck size={12} uniProps={iconUniProps} />;
        }
        if (isHovered) {
          return <ThemedCopy size={12} uniProps={iconUniProps} />;
        }
        return <Icon size={12} uniProps={iconUniProps} />;
      })()}
      <Text style={textStyle} numberOfLines={1} testID={testID}>
        {value}
      </Text>
    </Pressable>
  );
}

function ChecksSummaryPill({
  count,
  presentation,
}: {
  count: number;
  presentation: CountedCheckPresentation;
}) {
  if (count === 0) return null;
  return (
    <View style={styles.checksSummaryPill}>
      <CheckPresentationIcon presentation={presentation} size={12} />
      <Text style={checksSummaryTextStyle(presentation)}>{count}</Text>
    </View>
  );
}

function checksSummaryTextStyle(presentation: CountedCheckPresentation) {
  const tone = getCheckPresentationTone(presentation);
  if (tone === "success") return styles.checksStatusTextPassed;
  if (tone === "danger") return styles.checksStatusTextFailed;
  if (tone === "warning") return styles.checksStatusTextPending;
  return styles.checksStatusTextMuted;
}

function ChecksSummaryContent({
  checks,
  forge,
  hovered,
}: {
  checks: NonNullable<PrHint["checks"]>;
  forge: PrHint["forge"];
  hovered: boolean;
}) {
  const { t } = useTranslation();
  const counts = countCheckPresentations(checks);

  const labelStyle = hovered
    ? [styles.checksSummaryLabel, styles.checksSummaryLabelHovered]
    : styles.checksSummaryLabel;
  const iconUniProps = hovered ? foregroundIconColorMapping : mutedIconColorMapping;
  const icon = getForgePresentation(normalizeForge(forge)).icon;

  return (
    <>
      {hovered ? (
        <ThemedExternalLink size={12} uniProps={iconUniProps} />
      ) : (
        renderChecksSummaryForgeIcon(icon, iconUniProps)
      )}
      <Text style={labelStyle}>{t("workspace.git.pr.sections.checks")}</Text>
      <View style={styles.checksSummaryCounts}>
        {COUNTED_CHECK_PRESENTATIONS.map((presentation) => (
          <ChecksSummaryPill
            key={presentation}
            count={counts[presentation]}
            presentation={presentation}
          />
        ))}
      </View>
    </>
  );
}

function ChecksSummaryPressable({
  checks,
  forge,
  url,
}: {
  checks: NonNullable<PrHint["checks"]>;
  forge: PrHint["forge"];
  url: string;
}) {
  const { t } = useTranslation();
  const counts = countCheckPresentations(checks);
  const accessibilityLabel = formatCheckPresentationCountsLabel(
    counts,
    t("workspace.git.pr.sections.checks"),
    t,
  );
  const handlePress = useCallback(() => {
    void openExternalUrl(buildForgeChecksUrl(forge, url) ?? url);
  }, [forge, url]);

  const renderChildren = useCallback(
    ({ hovered }: { pressed: boolean; hovered?: boolean }) => (
      <ChecksSummaryContent checks={checks} forge={forge} hovered={Boolean(hovered)} />
    ),
    [checks, forge],
  );

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="link"
      style={checksSummaryPressableStyle}
      onPress={handlePress}
    >
      {renderChildren}
    </Pressable>
  );
}

function checksSummaryPressableStyle({ hovered = false }: { pressed: boolean; hovered?: boolean }) {
  return [styles.checksSummaryRow, hovered && styles.listRowHovered];
}

function PrBadge({ hint, style }: { hint: PrHint; style?: StyleProp<ViewStyle> }) {
  const { t } = useTranslation();
  const [isHovered, setIsHovered] = useState(false);

  const handlePressIn = useCallback((event: GestureResponderEvent) => {
    event.stopPropagation();
  }, []);

  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      void openExternalUrl(hint.url);
    },
    [hint.url],
  );

  const handleHoverIn = useCallback(() => setIsHovered(true), []);
  const handleHoverOut = useCallback(() => setIsHovered(false), []);

  // Callers that place the badge in a list of icon+text rows pass that row's layout in, so the
  // icon and text land on the same rails as their neighbors instead of on the badge's tighter
  // inline spacing.
  const pressableStyle = useCallback(
    ({ pressed }: PressableStateCallbackType) => [
      prBadgeStyles.badge,
      style,
      pressed && prBadgeStyles.badgePressed,
    ],
    [style],
  );

  const textStyle = isHovered
    ? [prBadgeStyles.text, prBadgeStyles.textHovered]
    : prBadgeStyles.text;
  const presentation = getForgePresentation(normalizeForge(hint.forge));

  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={t("workspace.git.pr.accessibility.pullRequest", {
        number: hint.number,
        context: presentation.changeRequestContext,
      })}
      hitSlop={4}
      onPressIn={handlePressIn}
      onPress={handlePress}
      onHoverIn={handleHoverIn}
      onHoverOut={handleHoverOut}
      style={pressableStyle}
    >
      {isHovered ? (
        <ThemedExternalLink size={12} uniProps={foregroundIconColorMapping} />
      ) : (
        <PullRequestStateIcon state={hint.state} size={12} />
      )}
      <Text style={textStyle} numberOfLines={1}>
        {hint.number}
      </Text>
    </Pressable>
  );
}

const prBadgeStyles = StyleSheet.create((theme) => ({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  badgePressed: {
    opacity: 0.82,
  },
  text: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    lineHeight: 14,
    color: theme.colors.foregroundMuted,
  },
  textHovered: {
    color: theme.colors.foreground,
  },
}));

const styles = StyleSheet.create((theme) => ({
  card: {
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    borderRadius: theme.borderRadius.lg,
    paddingTop: theme.spacing[2],
    width: HOVER_CARD_WIDTH,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
    elevation: 8,
    zIndex: 1000,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingBottom: theme.spacing[2],
  },
  cardTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    flex: 1,
    minWidth: 0,
  },
  cardInfoRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[3],
    paddingBottom: theme.spacing[2],
  },
  cardInfoText: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
  },
  cardInfoTextHovered: {
    color: theme.colors.foreground,
  },
  separator: {
    height: 1,
    backgroundColor: theme.colors.border,
  },
  listRowHovered: {
    backgroundColor: theme.colors.surface2,
  },
  checksSummaryRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: 6,
    minHeight: 28,
  },
  checksSummaryLabel: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  checksSummaryLabelHovered: {
    color: theme.colors.foreground,
  },
  checksSummaryCounts: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flex: 1,
    justifyContent: "flex-end",
  },
  checksSummaryPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  checksStatusTextFailed: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.statusDanger,
  },
  checksStatusTextPending: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.statusWarning,
  },
  checksStatusTextPassed: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.statusSuccess,
  },
  checksStatusTextMuted: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
}));
