import { createContext, memo, useCallback, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ChevronRight, FileDiff, FileMinus, FilePen, FilePlus } from "lucide-react-native";
import { stripCwdPrefix } from "@ait/protocol/path-utils";
import { DiffStat } from "@/components/diff-stat";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { TurnCheckpointActions, type CheckpointWorkspace } from "./checkpoint-actions";
import type { TurnChanges, TurnFileChange } from "./model";

const ICON_SIZE = 14;

const ThemedFileDiff = withUnistyles(FileDiff);
const changeKinds = {
  added: { icon: withUnistyles(FilePlus), label: "turnChanges.added" },
  edited: { icon: withUnistyles(FilePen), label: "turnChanges.edited" },
  deleted: { icon: withUnistyles(FileMinus), label: "workspace.git.diff.deletedFile" },
} as const;
const ThemedChevronRight = withUnistyles(ChevronRight);

type HoverablePressableState = PressableStateCallbackType & { hovered?: boolean };

function headerStyle({ hovered, pressed }: HoverablePressableState) {
  return [styles.header, (Boolean(hovered) || pressed) && styles.active];
}

function rowStyle({ hovered, pressed }: HoverablePressableState) {
  return [styles.row, (Boolean(hovered) || pressed) && styles.active];
}

const TurnChangeRow = memo(function TurnChangeRow({
  file,
  cwd,
  onOpenFile,
}: {
  file: TurnFileChange;
  cwd: string | undefined;
  onOpenFile: (file: TurnFileChange) => void;
}) {
  const { t } = useTranslation();
  const displayPath = stripCwdPrefix(file.filePath, cwd);
  const { icon: KindIcon, label } = changeKinds[file.kind];
  const kindLabel = t(label);
  const handlePress = useCallback(() => onOpenFile(file), [file, onOpenFile]);
  return (
    <Pressable
      testID="turn-changes-file"
      accessibilityRole="button"
      accessibilityLabel={`${kindLabel}: ${displayPath}`}
      onPress={handlePress}
      style={rowStyle}
    >
      <KindIcon size={ICON_SIZE} uniProps={mutedIconColorMapping} />
      <Text style={styles.path} numberOfLines={1} ellipsizeMode="head">
        {displayPath}
      </Text>
      <DiffStat additions={file.additions} deletions={file.deletions} />
    </Pressable>
  );
});

/**
 * Show live tool estimates while the turn runs and the recorded net changes once available.
 */
export const TurnChangesCard = memo(function TurnChangesCard({
  changes,
  cwd,
  workspace = null,
  expanded,
  onExpandedChange,
  onOpenFile,
}: {
  changes: TurnChanges;
  cwd: string | undefined;
  /** Offers the turn's checkpoint for this workspace; null where the stream is read-only. */
  workspace?: CheckpointWorkspace | null;
  expanded: boolean;
  onExpandedChange: (key: string, expanded: boolean) => void;
  onOpenFile: (file: TurnFileChange) => void;
}) {
  const { t } = useTranslation();
  const toggle = useCallback(
    () => onExpandedChange(changes.key, !expanded),
    [changes.key, expanded, onExpandedChange],
  );
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  const { checkpoint } = changes;
  return (
    <View style={styles.card} testID="turn-changes-card">
      <Pressable
        testID="turn-changes-header"
        accessibilityRole="button"
        accessibilityState={accessibilityState}
        onPress={toggle}
        style={headerStyle}
      >
        <ThemedFileDiff size={ICON_SIZE} uniProps={mutedIconColorMapping} />
        <Text style={styles.title} numberOfLines={1}>
          {t("turnChanges.title", { count: changes.files.length })}
        </Text>
        <DiffStat additions={changes.additions} deletions={changes.deletions} />
        <View style={styles.spacer} />
        <View style={expanded ? styles.chevronExpanded : undefined}>
          <ThemedChevronRight size={ICON_SIZE} uniProps={mutedIconColorMapping} />
        </View>
      </Pressable>
      {expanded ? (
        <View style={styles.files}>
          {changes.files.map((file) => (
            <TurnChangeRow key={file.filePath} file={file} cwd={cwd} onOpenFile={onOpenFile} />
          ))}
        </View>
      ) : null}
      {expanded && workspace && checkpoint?.backend === "layerfs" ? (
        <TurnCheckpointActions workspace={workspace} commit={checkpoint.commit} />
      ) : null}
    </View>
  );
});

export interface TurnChangesActions {
  cwd: string | undefined;
  /** The workspace these turns worked in; null where the stream is read-only. */
  workspace?: CheckpointWorkspace | null;
  expandedKeys: ReadonlySet<string>;
  onExpandedChange: (key: string, expanded: boolean) => void;
  onOpenFile: (file: TurnFileChange) => void;
}

const TurnChangesContext = createContext<TurnChangesActions | null>(null);

/** Supplies the stream's expansion state and file opener to every turn's changes card. */
export const TurnChangesProvider = TurnChangesContext.Provider;

/** The changes card of one turn footer; renders nothing when the turn changed no files. */
export function TurnChangesSlot({ changes }: { changes: TurnChanges | null }) {
  const actions = useContext(TurnChangesContext);
  if (!changes || !actions) {
    return null;
  }
  return (
    <View style={styles.slot}>
      <TurnChangesCard
        changes={changes}
        cwd={actions.cwd}
        workspace={actions.workspace}
        expanded={actions.expandedKeys.has(changes.key)}
        onExpandedChange={actions.onExpandedChange}
        onOpenFile={actions.onOpenFile}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  slot: {
    marginBottom: theme.spacing[2],
  },
  card: {
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  active: {
    backgroundColor: theme.colors.surface1,
  },
  title: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  spacer: {
    flex: 1,
  },
  chevronExpanded: {
    transform: [{ rotate: "90deg" }],
  },
  files: {
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
    paddingVertical: theme.spacing[1],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
  },
  path: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
}));
