import React, { memo, useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { ChevronRight, FileSymlink, TriangleAlert, Wrench } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { DiffStat } from "@/components/diff-stat";
import { ExpandableBadge } from "@/components/message";
import { ToolCallDetailsContent } from "@/components/tool-call-details";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import {
  extraMutedIconColorMapping,
  foregroundIconColorMapping,
  statusDangerIconColorMapping,
} from "@/components/ui/icon-color";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { ToolCallItem } from "@/types/stream";
import type { Theme } from "@/styles/theme";
import { buildToolCallPresentation } from "../../presentation";
import { resolveToolCallIcon } from "../../tool-call-icon";
import { useTargetAgentTitle } from "../../use-target-agent-title";
import { describeToolCall } from "../grouping";
import {
  overviewEditLineCounts,
  overviewStepVerb,
  type OverviewSummary,
  type OverviewToolCallGroup,
} from "./model";
import { OverviewToolCallGroupSheet } from "./sheet";

interface OverviewGroupProps {
  group: OverviewToolCallGroup;
  expanded: boolean;
  isLastInSequence: boolean;
  onExpandedChange: (groupId: string, expanded: boolean) => void;
  /** Host of the agent that made the calls; names the agent a daemon call acts on. */
  serverId?: string;
  /** Working directory the calls' paths are shown relative to. */
  cwd?: string;
  onOpenFilePath?: (filePath: string) => void;
  /** The calls rendered one by one; the compact layout lists them in its sheet. */
  children: ReactNode;
}

const TOOL_CALL_GROUP_MAX_HEIGHT = 400;
// The same cap the stream gives a grouped call's detail.
const STEP_DETAIL_MAX_HEIGHT = 200;

const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedFileSymlink = withUnistyles(FileSymlink);
const ThemedTriangleAlert = withUnistyles(TriangleAlert);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const spinnerColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundExtraMuted });

function joinSummaryParts(parts: string[], conjunction: string): string {
  if (parts.length === 0) {
    return "";
  }
  let joined = parts[0] ?? "";
  if (parts.length === 2) {
    joined = `${parts[0]} ${conjunction} ${parts[1]}`;
  } else if (parts.length > 2) {
    joined = `${parts.slice(0, -1).join(", ")}, ${conjunction} ${parts.at(-1)}`;
  }
  const firstCharacter = joined[0];
  return firstCharacter ? `${firstCharacter.toLocaleUpperCase()}${joined.slice(1)}` : joined;
}

function useOverviewSummary(summary: OverviewSummary): string {
  const { t } = useTranslation();
  return useMemo(() => {
    const parts: string[] = [];
    const entries = [
      [summary.editedFileCount, "toolCallGroup.editedFiles"],
      [summary.commandCount, "toolCallGroup.commands"],
      [summary.readFileCount, "toolCallGroup.readFiles"],
      [summary.searchCount, "toolCallGroup.searches"],
      [summary.otherToolCount, "toolCallGroup.otherTools"],
      [summary.paseoCallCount, "toolCallGroup.paseoCalls"],
    ] as const;
    for (const [count, key] of entries) {
      if (count > 0) {
        parts.push(t(`${key}.${count === 1 ? "one" : "other"}`, { count }));
      }
    }
    return joinSummaryParts(parts, t("toolCallGroup.and"));
  }, [summary, t]);
}

interface OverviewStepRowProps {
  call: ToolCallItem;
  isFirst: boolean;
  isOpen: boolean;
  serverId?: string;
  cwd?: string;
  onOpenFilePath?: (filePath: string) => void;
  onOpenChange: (callId: string, open: boolean) => void;
}

/** One call of the group: a short verb, the path or command it acted on, and its line counts. */
const OverviewStepRow = memo(function OverviewStepRow({
  call,
  isFirst,
  isOpen,
  serverId,
  cwd,
  onOpenFilePath,
  onOpenChange,
}: OverviewStepRowProps) {
  const { t } = useTranslation();
  const [isHovered, setIsHovered] = useState(false);
  const descriptor = useMemo(() => describeToolCall(call), [call]);
  const targetAgentTitle = useTargetAgentTitle({
    serverId,
    toolName: descriptor.name,
    detail: descriptor.detail,
  });
  const presentation = useMemo(
    () =>
      buildToolCallPresentation({
        toolName: descriptor.name,
        status: descriptor.status,
        error: descriptor.error ?? null,
        detail: descriptor.detail,
        metadata: descriptor.metadata,
        cwd,
        targetAgentTitle,
        resolveIcon: resolveToolCallIcon,
      }),
    [descriptor, cwd, targetAgentTitle],
  );
  const verb = overviewStepVerb(descriptor.name, descriptor.detail);
  const lineCounts = useMemo(() => overviewEditLineCounts(descriptor.detail), [descriptor.detail]);
  const isFailed = descriptor.status === "failed";
  const canOpen = presentation.canOpenDetails;
  const openFilePath = presentation.openFilePath;

  const toggle = useCallback(() => {
    onOpenChange(call.id, !isOpen);
  }, [call.id, isOpen, onOpenChange]);
  const openFile = useCallback(() => {
    if (openFilePath && onOpenFilePath) {
      onOpenFilePath(openFilePath);
    }
  }, [onOpenFilePath, openFilePath]);
  const hoverIn = useCallback(() => setIsHovered(true), []);
  const hoverOut = useCallback(() => setIsHovered(false), []);

  const Icon = presentation.icon;
  const ThemedIcon = useMemo(() => withUnistyles(Icon), [Icon]);

  return (
    <View style={isFirst ? null : styles.stepDivider}>
      <Pressable
        testID="tool-call-group-step"
        onPress={canOpen ? toggle : undefined}
        disabled={!canOpen}
        onHoverIn={hoverIn}
        onHoverOut={hoverOut}
        accessibilityRole={canOpen ? "button" : undefined}
        accessibilityState={canOpen ? { expanded: isOpen } : undefined}
        style={styles.stepRow}
      >
        {isFailed ? (
          <ThemedTriangleAlert size={14} uniProps={statusDangerIconColorMapping} />
        ) : (
          <ThemedIcon
            size={14}
            uniProps={isHovered || isOpen ? foregroundIconColorMapping : extraMutedIconColorMapping}
          />
        )}
        <Text style={isFailed ? styles.stepVerbFailed : styles.stepVerb} numberOfLines={1}>
          {verb ? t(`toolCallGroup.verbs.${verb}`) : presentation.displayName}
        </Text>
        <Text style={styles.stepTarget} numberOfLines={1}>
          {presentation.summary ?? ""}
        </Text>
        {lineCounts ? (
          <DiffStat
            additions={lineCounts.additions}
            deletions={lineCounts.deletions}
            variant="muted"
            testID="tool-call-group-step-lines"
          />
        ) : null}
        {isHovered && openFilePath && onOpenFilePath ? (
          <Pressable
            onPress={openFile}
            accessibilityRole="button"
            accessibilityLabel={t("message.actions.openFile")}
            testID="tool-call-group-step-open-file"
            hitSlop={6}
          >
            <ThemedFileSymlink size={14} uniProps={extraMutedIconColorMapping} />
          </Pressable>
        ) : null}
      </Pressable>
      {isOpen && canOpen ? (
        <View style={styles.stepDetail}>
          <ToolCallDetailsContent
            toolName={descriptor.name}
            detail={presentation.detail}
            errorText={presentation.errorText}
            maxHeight={STEP_DETAIL_MAX_HEIGHT}
            showLoadingSkeleton={presentation.isLoadingDetails}
          />
        </View>
      ) : null}
    </View>
  );
});

export const OverviewToolCallGroupView = memo(function OverviewToolCallGroupView({
  group,
  expanded,
  isLastInSequence,
  onExpandedChange,
  serverId,
  cwd,
  onOpenFilePath,
  children,
}: OverviewGroupProps) {
  const { t } = useTranslation();
  const scrollRef = useRef<ScrollView>(null);
  const isCompact = useIsCompactFormFactor();
  const aggregateSummary = useOverviewSummary(group.summary);
  const [openStepIds, setOpenStepIds] = useState<ReadonlySet<string>>(() => new Set());
  const hasOpenStep = openStepIds.size > 0;

  // Follow new steps as they arrive, but leave the scroll alone once a step's detail is open.
  const scrollToLatest = useCallback(() => {
    if (!hasOpenStep) {
      scrollRef.current?.scrollToEnd({ animated: false });
    }
  }, [hasOpenStep]);
  const toggle = useCallback(() => {
    onExpandedChange(group.run.id, !expanded);
  }, [expanded, group.run.id, onExpandedChange]);
  const close = useCallback(() => {
    onExpandedChange(group.run.id, false);
  }, [group.run.id, onExpandedChange]);
  const setStepOpen = useCallback((callId: string, open: boolean) => {
    setOpenStepIds((previous) => {
      const next = new Set(previous);
      if (open) next.add(callId);
      else next.delete(callId);
      return next;
    });
  }, []);

  if (isCompact) {
    return (
      <>
        <ExpandableBadge
          testID="tool-call-group"
          label={aggregateSummary}
          icon={Wrench}
          isLoading={group.isLoading}
          isExpanded={false}
          isLastInSequence={isLastInSequence}
          onToggle={toggle}
        />
        <OverviewToolCallGroupSheet visible={expanded} summary={aggregateSummary} onClose={close}>
          {children}
        </OverviewToolCallGroupSheet>
      </>
    );
  }

  const stepCount = group.run.calls.length;
  return (
    <View
      testID="tool-call-group"
      style={[styles.card, isLastInSequence ? styles.cardLastInSequence : styles.cardSpacing]}
    >
      <Pressable
        testID="tool-call-group-header"
        onPress={toggle}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityHint={aggregateSummary || undefined}
        style={styles.header}
      >
        <View style={expanded ? styles.chevronExpanded : null}>
          <ThemedChevronRight size={14} uniProps={extraMutedIconColorMapping} />
        </View>
        <Text style={styles.headerLabel} numberOfLines={1}>
          {t(`toolCallGroup.steps.${stepCount === 1 ? "one" : "other"}`, { count: stepCount })}
        </Text>
        {group.isLoading ? (
          <View testID="tool-call-group-loading">
            <ThemedLoadingSpinner uniProps={spinnerColorMapping} />
          </View>
        ) : null}
        {!expanded && aggregateSummary ? (
          <Text style={styles.headerSummary} numberOfLines={1}>
            {aggregateSummary}
          </Text>
        ) : null}
      </Pressable>
      {expanded ? (
        <ScrollView
          ref={scrollRef}
          style={styles.scroll}
          nestedScrollEnabled
          showsVerticalScrollIndicator
          onContentSizeChange={scrollToLatest}
        >
          <View style={styles.steps}>
            {group.run.calls.map((call, index) => (
              <OverviewStepRow
                key={call.id}
                call={call}
                isFirst={index === 0}
                isOpen={openStepIds.has(call.id)}
                serverId={serverId}
                cwd={cwd}
                onOpenFilePath={onOpenFilePath}
                onOpenChange={setStepOpen}
              />
            ))}
          </View>
        </ScrollView>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  card: {
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.xl,
    overflow: "hidden",
  },
  cardSpacing: {
    marginBottom: theme.spacing[2],
  },
  cardLastInSequence: {
    marginBottom: theme.spacing[4],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: theme.spacing[8],
    paddingHorizontal: theme.spacing[3],
  },
  chevronExpanded: {
    transform: [{ rotate: "90deg" }],
  },
  headerLabel: {
    flexShrink: 0,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"],
  },
  headerSummary: {
    flex: 1,
    minWidth: 0,
    textAlign: "right",
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundExtraMuted,
    fontVariant: ["tabular-nums"],
  },
  scroll: {
    maxHeight: TOOL_CALL_GROUP_MAX_HEIGHT,
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
  },
  steps: {
    flexDirection: "column",
  },
  stepDivider: {
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
  },
  stepRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: theme.spacing[8],
    paddingHorizontal: theme.spacing[3],
  },
  stepVerb: {
    flexShrink: 0,
    maxWidth: "40%",
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundExtraMuted,
  },
  stepVerbFailed: {
    flexShrink: 0,
    maxWidth: "40%",
    fontSize: theme.fontSize.sm,
    color: theme.colors.statusDanger,
  },
  stepTarget: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    color: theme.colors.foregroundMuted,
  },
  stepDetail: {
    paddingHorizontal: theme.spacing[3],
    paddingBottom: theme.spacing[2],
  },
}));
