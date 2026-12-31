import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Check, HardDrive, RotateCw, ShieldCheck } from "lucide-react-native";
import { useShallow } from "zustand/shallow";
import type {
  WorkspaceStorageCompactOutcome,
  WorkspaceStorageDoctorOutcome,
  WorkspaceStorageEntry,
  WorkspaceStorageSharedPool,
} from "@ait/protocol/workspace-storage";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Button } from "@/components/ui/button";
import { accentForegroundIconColorMapping } from "@/components/ui/icon-color";
import { useToast } from "@/contexts/toast-context";
import { bytes } from "@/host-monitor/model";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { formatTimeAgo } from "@/utils/time";
import { archiveConfirmedWorkspace } from "@/workspace/use-workspace-archive";
import {
  archiveEffect,
  archiveOrder,
  buildStorageRows,
  hasUncommittedChanges,
  measuredTotal,
  scanProgress,
  strands,
  summarizeSharedStorage,
  unlistedWorkspaces,
  type ArchiveEffect,
  type SharedStorageSummary,
  type StorageRow,
} from "./model";
import { useWorkspaceStorage } from "./queries";

const ThemedCheck = withUnistyles(Check);
const NO_WORKSPACES: readonly WorkspaceDescriptor[] = [];
const NO_ENTRIES: readonly WorkspaceStorageEntry[] = [];
const NO_SHARED_POOLS: readonly WorkspaceStorageSharedPool[] = [];

/**
 * One host's Storage page in Settings: how much disk each Workspace's folder uses, measured when
 * the user asks, listed largest first, with archiving for one row or for the selected rows.
 */
export function WorkspaceStorageSettingsPage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const {
    storage,
    connected,
    supported,
    maintenanceSupported,
    restricted,
    loading,
    scanning,
    error,
    scan,
    compacting,
    compactResult,
    compactError,
    compact,
    checking,
    doctorResult,
    doctorError,
    doctor,
  } = useWorkspaceStorage(serverId);
  const workspaces = useSessionStore(
    useShallow((state) => {
      const known = state.sessions[serverId]?.workspaces;
      return known ? [...known.values()] : NO_WORKSPACES;
    }),
  );
  const hydrated = useSessionStore(
    (state) => state.sessions[serverId]?.hasHydratedWorkspaces ?? false,
  );
  const entries = storage?.entries ?? NO_ENTRIES;
  const sharedPools = storage?.sharedPools ?? NO_SHARED_POOLS;
  const rows = useMemo(() => buildStorageRows(entries, workspaces), [entries, workspaces]);
  const sharedSummary = useMemo(
    () => summarizeSharedStorage(sharedPools, rows),
    [sharedPools, rows],
  );
  // The host keeps a directory for a Workspace opened after the scan, so they count as its users.
  const unlisted = useMemo(() => unlistedWorkspaces(entries, workspaces), [entries, workspaces]);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [archiving, setArchiving] = useState<ArchiveProgress | null>(null);
  // A row that was archived or left the scan is no longer selected.
  const selected = useMemo(
    () => new Set(rows.filter((row) => picked.has(row.workspaceId)).map((row) => row.workspaceId)),
    [picked, rows],
  );
  const allSelected = rows.length > 0 && selected.size === rows.length;
  const effect = useMemo(() => archiveEffect(rows, selected, unlisted), [rows, selected, unlisted]);
  const toggle = useCallback((workspaceId: string) => {
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(workspaceId)) next.add(workspaceId);
      return next;
    });
  }, []);
  const toggleAll = useCallback(() => {
    setPicked(allSelected ? new Set() : new Set(rows.map((row) => row.workspaceId)));
  }, [allSelected, rows]);

  /**
   * Archives `targets` once the user agrees to `question`. Resolves to the rows left unarchived,
   * each with the host's refusal, or without one when it was skipped because of an earlier one.
   */
  const archive = useCallback(
    async (
      targets: readonly StorageRow[],
      question: { title: string; message: string },
      bulk: boolean,
    ): Promise<{ row: StorageRow; error?: unknown }[] | null> => {
      const confirmed = await confirmDialog({
        ...question,
        confirmLabel: t("workspaceStorage.archive"),
        cancelLabel: t("common.actions.cancel"),
        destructive: true,
      });
      if (!confirmed) return null;
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) {
        toast.error(t("sidebar.workspace.toasts.hostDisconnected"));
        return null;
      }
      // One at a time: the host queues a connection's requests and refuses a burst.
      const failed: { row: StorageRow; error?: unknown }[] = [];
      setArchiving({ done: 0, total: targets.length, bulk });
      for (const [index, row] of archiveOrder(targets).entries()) {
        // A Workspace that could not be archived still sits in this one's directory: archiving
        // this one now would keep the directory on disk with no Workspace left to delete it.
        if (failed.some((left) => strands(row, left.row))) {
          failed.push({ row });
        } else {
          try {
            await archiveConfirmedWorkspace({ client, serverId, workspaceId: row.workspaceId });
          } catch (error) {
            failed.push({ row, error });
          }
        }
        setArchiving({ done: index + 1, total: targets.length, bulk });
      }
      setArchiving(null);
      return failed;
    },
    [serverId, t, toast],
  );

  const archiveSelected = useCallback(async () => {
    const targets = rows.filter((row) => selected.has(row.workspaceId));
    if (targets.length === 0) return;
    const question = {
      title: t("workspaceStorage.bulk.title"),
      message: bulkMessage(t, targets.length, effect),
    };
    const failed = await archive(targets, question, true);
    if (failed === null) return;
    setPicked(new Set(failed.map(({ row }) => row.workspaceId)));
    if (failed.length > 0) {
      toast.error(
        t("workspaceStorage.bulk.failed", {
          names: failed.map(({ row }) => row.workspace.name).join(", "),
        }),
      );
    }
  }, [archive, effect, rows, selected, t, toast]);
  const handleArchiveSelected = useCallback(() => void archiveSelected(), [archiveSelected]);

  const archiveRow = useCallback(
    async (row: StorageRow) => {
      const { name } = row.workspace;
      const question = {
        title: t("workspace.git.actions.archiveWarning.title", { workspaceName: name }),
        message: rowMessage(t, row, archiveEffect(rows, new Set([row.workspaceId]), unlisted)),
      };
      const failed = await archive([row], question, false);
      const refusal = failed?.[0];
      if (!refusal) return;
      const { error } = refusal;
      toast.error(
        error instanceof Error ? error.message : t("sidebar.workspace.toasts.archiveFailed"),
      );
    },
    [archive, rows, t, toast, unlisted],
  );
  const handleArchiveRow = useCallback((row: StorageRow) => void archiveRow(row), [archiveRow]);
  const handleScan = useCallback(() => void scan(), [scan]);
  const handleCompact = useCallback(() => void compact(), [compact]);
  const handleDoctor = useCallback(() => void doctor(), [doctor]);

  const available = connected && supported;
  const scanned = storage !== null && storage.state !== "idle";
  const busy = archiving !== null;
  // Sizes arriving from a running scan reorder the list, so a row can move under the pointer.
  // Archive names its Workspace before doing anything; a selection does not, so it waits.
  const selectable = !busy && !scanning;
  const trailing = available ? (
    <Button
      variant="outline"
      size="sm"
      leftIcon={RotateCw}
      loading={scanning}
      disabled={busy}
      onPress={handleScan}
      testID="workspace-storage-scan"
    >
      {scanLabel(t, scanning, scanned)}
    </Button>
  ) : null;

  return (
    <SettingsSection
      title={t("workspaceStorage.title")}
      description={t("workspaceStorage.description")}
      trailing={trailing}
      testID="workspace-storage"
    >
      {error ? (
        <Text accessibilityRole="alert" style={settingsStyles.rowError}>
          {error}
        </Text>
      ) : null}
      {!available || !scanned ? (
        <View style={[settingsStyles.panel, styles.notice]} testID="workspace-storage-notice">
          <Text style={styles.noticeText}>
            {noticeText(t, { connected, restricted, supported, loading })}
          </Text>
        </View>
      ) : (
        <>
          {sharedSummary ? (
            <SharedStorageCard
              summary={sharedSummary}
              maintenanceSupported={maintenanceSupported}
              disabled={busy || scanning}
              compacting={compacting}
              compactResult={compactResult}
              compactError={compactError}
              onCompact={handleCompact}
              checking={checking}
              doctorResult={doctorResult}
              doctorError={doctorError}
              onDoctor={handleDoctor}
            />
          ) : null}
          {rows.length > 0 ? (
            <Text style={styles.summary} testID="workspace-storage-summary">
              {summaryText(t, rows, storage)}
            </Text>
          ) : null}
          {storage.state === "complete" && unlisted.length > 0 ? (
            <Text style={styles.summary} testID="workspace-storage-not-listed">
              {t("workspaceStorage.notListed", { added: unlisted.length })}
            </Text>
          ) : null}
          {rows.length === 0 ? (
            <EmptyList
              hydrated={hydrated}
              measuring={storage.state === "scanning"}
              unlisted={unlisted.length > 0}
            />
          ) : (
            <View style={settingsStyles.card} testID="workspace-storage-list">
              <View style={[settingsStyles.row, styles.header]}>
                <View style={styles.selectAll}>
                  <Checkbox
                    checked={allSelected}
                    disabled={!selectable}
                    label={t("workspaceStorage.selectAll")}
                    onPress={toggleAll}
                    testID="workspace-storage-select-all"
                  />
                  <Text style={settingsStyles.rowTitle}>{t("workspaceStorage.selectAll")}</Text>
                </View>
                <View style={styles.actions}>
                  {selected.size > 0 && !busy ? (
                    <Text style={styles.frees} testID="workspace-storage-frees">
                      {freesLabel(t, effect)}
                    </Text>
                  ) : null}
                  <Button
                    variant="destructive"
                    size="sm"
                    loading={archiving?.bulk === true}
                    disabled={selected.size === 0 || !selectable}
                    onPress={handleArchiveSelected}
                    testID="workspace-storage-archive-selected"
                  >
                    {archiving?.bulk
                      ? t("workspaceStorage.archivingSelected", {
                          done: archiving.done,
                          total: archiving.total,
                        })
                      : t("workspaceStorage.archiveSelected", { selected: selected.size })}
                  </Button>
                </View>
              </View>
              {rows.map((row) => (
                <StorageRowView
                  key={row.workspaceId}
                  row={row}
                  checked={selected.has(row.workspaceId)}
                  selectable={selectable}
                  busy={busy}
                  onToggle={toggle}
                  onArchive={handleArchiveRow}
                />
              ))}
            </View>
          )}
        </>
      )}
    </SettingsSection>
  );
}

type Translate = ReturnType<typeof useTranslation>["t"];

/** How far an archive is. `bulk` is false when it was started from one row's own button. */
interface ArchiveProgress {
  done: number;
  total: number;
  bulk: boolean;
}

function scanLabel(t: Translate, scanning: boolean, scanned: boolean): string {
  if (scanning) return t("workspaceStorage.calculating");
  return scanned ? t("workspaceStorage.recalculate") : t("workspaceStorage.calculate");
}

function noticeText(
  t: Translate,
  host: { connected: boolean; restricted: boolean; supported: boolean; loading: boolean },
): string {
  if (!host.connected) return t("workspaceStorage.offline");
  // Updating the host does not help a guest of one project or workspace.
  if (host.restricted) return t("workspaceStorage.restricted");
  if (!host.supported) return t("workspaceStorage.upgrade");
  return host.loading ? t("workspaceStorage.loading") : t("workspaceStorage.empty");
}

function summaryText(
  t: Translate,
  rows: readonly StorageRow[],
  storage: { state: string; completedAt?: string | null },
): string {
  if (storage.state === "scanning") return t("workspaceStorage.progress", scanProgress(rows));
  const total = measuredTotal(rows);
  const size = bytes(total.bytes);
  const completed = storage.completedAt ? new Date(storage.completedAt) : null;
  if (completed && !Number.isNaN(completed.getTime())) {
    const time = formatTimeAgo(completed);
    return total.exact
      ? t("workspaceStorage.summary", { size, time })
      : t("workspaceStorage.summaryAtLeast", { size, time });
  }
  return total.exact
    ? t("workspaceStorage.total", { size })
    : t("workspaceStorage.totalAtLeast", { size });
}

/** What the selection frees, beside the button that archives it. */
function freesLabel(t: Translate, effect: ArchiveEffect): string {
  const size = bytes(effect.freed.bytes);
  if (effect.freed.exact) return t("workspaceStorage.frees", { size });
  return effect.freed.bytes > 0
    ? t("workspaceStorage.freesAtLeast", { size })
    : t("workspaceStorage.freesUnknown");
}

function paragraphs(lines: readonly (string | null)[]): string {
  return lines.filter((line) => line !== null).join("\n\n");
}

/**
 * What the user agrees to when archiving several Workspaces at once. Whether files are deleted is
 * said from the directories the host deletes, never from their size: one that was not measured is
 * deleted all the same. That nothing is deleted is said only when the host owns none of them:
 * whether another Workspace keeps a directory is this client's reading, not the host's.
 */
function bulkMessage(t: Translate, count: number, effect: ArchiveEffect): string {
  const { deleted, held } = effect;
  const found = deleted.filter((directory) => !directory.missing);
  const gone = deleted.filter((directory) => directory.missing);
  const size = bytes(effect.freed.bytes);
  let freed: string | null = null;
  if (found.length > 0) {
    if (effect.freed.exact) freed = t("workspaceStorage.bulk.frees", { size });
    else if (effect.freed.bytes > 0) freed = t("workspaceStorage.bulk.freesAtLeast", { size });
    else freed = t("workspaceStorage.bulk.freesUnknown");
  } else if (deleted.length === 0 && held.length === 0) {
    freed = t("workspaceStorage.freesNothing");
  }
  const names = (list: readonly StorageRow[]) => list.map((row) => row.workspace.name).join(", ");
  const paths = (list: readonly { path: string }[]) => list.map((item) => item.path).join(", ");
  const atRisk = new Map(
    [...deleted, ...held].flatMap((directory) =>
      directory.rows.map((row) => [row.workspaceId, row] as const),
    ),
  );
  const unsaved = [...atRisk.values()].filter((row) => hasUncommittedChanges(row.workspace));
  const isolated = [...atRisk.values()].filter((row) => row.workspace.isolatedDirectory);
  const repositories = deleted.flatMap((directory) => directory.repositories);
  // Named by the Workspace opened on it when that is selected, otherwise by the folder itself.
  const folders = deleted
    .filter((directory) => directory.wholeFolder)
    .map(
      (directory) =>
        directory.rows.find((row) => row.path === directory.path)?.workspace.name ?? directory.path,
    );
  return paragraphs([
    t("workspaceStorage.bulk.closes", { selected: count }),
    freed,
    gone.length > 0 ? t("workspaceStorage.bulk.missing", { names: paths(gone) }) : null,
    held.length > 0 ? t("workspaceStorage.bulk.held", { names: paths(held) }) : null,
    unsaved.length > 0 ? t("workspaceStorage.bulk.unsaved", { names: names(unsaved) }) : null,
    isolated.length > 0 ? t("workspaceStorage.bulk.isolated", { names: names(isolated) }) : null,
    folders.length > 0 ? t("workspaceStorage.bulk.folders", { names: folders.join(", ") }) : null,
    repositories.length > 0
      ? t("workspaceStorage.bulk.repositories", { names: names(repositories) })
      : null,
    atRisk.size > 0 ? t("workspaceStorage.commitsStay") : null,
  ]);
}

/** What archiving does to the one directory `directory`, with its size when that is known. */
function deletesLine(t: Translate, directory: ArchiveEffect["deleted"][number]): string {
  const folder = directory.path;
  const size = bytes(directory.size.bytes);
  if (directory.missing) return t("workspaceStorage.single.missing", { folder });
  if (directory.size.exact) return t("workspaceStorage.single.frees", { folder, size });
  return directory.size.bytes > 0
    ? t("workspaceStorage.single.freesAtLeast", { folder, size })
    : t("workspaceStorage.single.freesUnknown", { folder });
}

/**
 * What the user agrees to when archiving `row` alone, where `effect` is what that does. Every
 * archive from this page asks, also one that deletes nothing: rows move up as others leave, and
 * the question names the Workspace a press landed on.
 */
function rowMessage(t: Translate, row: StorageRow, effect: ArchiveEffect): string {
  const closes = t("workspaceStorage.single.closes");
  // The host owns no directory for it: the only case in which the files certainly stay.
  if (row.reclaimPath === null) return paragraphs([closes, t("workspaceStorage.freesNothing")]);
  const unsaved = hasUncommittedChanges(row.workspace)
    ? t("workspaceStorage.single.unsaved")
    : null;
  const [directory] = effect.deleted;
  if (!directory) {
    const held = effect.held.map((folder) =>
      t("workspaceStorage.single.held", { folder: folder.path, names: folder.users.join(", ") }),
    );
    return paragraphs([closes, ...held, unsaved, t("workspaceStorage.commitsStay")]);
  }
  const members = row.workspace.superWorkspace?.members;
  if (members) {
    // The sidebar's own warning for a super workspace names the projects. It does not say that
    // whatever else was put in the folder goes too, so the sentence about that comes first.
    const projects = members.map((member) => member.name).join(", ");
    return paragraphs([
      closes,
      deletesLine(t, directory),
      t("workspaceStorage.single.wholeFolder"),
      t("workspace.git.actions.archiveWarning.superWorkspace", { projects }),
    ]);
  }
  const original = row.workspace.isolatedDirectory?.sourceDirectory;
  if (original) {
    return paragraphs([
      closes,
      deletesLine(t, directory),
      t("workspace.git.actions.archiveWarning.isolatedDirectory", { directory: original }),
    ]);
  }
  return paragraphs([
    closes,
    deletesLine(t, directory),
    directory.wholeFolder ? t("workspaceStorage.single.wholeFolder") : null,
    unsaved,
    directory.repositories.length > 0 ? t("workspaceStorage.single.repository") : null,
    t("workspaceStorage.commitsStay"),
  ]);
}

/** In place of the list. Says the host has no Workspaces only once this client knows them all. */
function EmptyList({
  hydrated,
  measuring,
  unlisted,
}: {
  hydrated: boolean;
  measuring: boolean;
  unlisted: boolean;
}) {
  const { t } = useTranslation();
  let text = t("workspaceStorage.noWorkspaces");
  if (!hydrated) text = t("workspaceStorage.loading");
  else if (measuring) text = t("workspaceStorage.measuring");
  // The line above the list already says which Workspaces the calculation lacks.
  else if (unlisted) return null;
  return (
    <View style={[settingsStyles.panel, styles.notice]} testID="workspace-storage-empty">
      <Text style={styles.noticeText}>{text}</Text>
    </View>
  );
}

function StorageRowView({
  row,
  checked,
  selectable,
  busy,
  onToggle,
  onArchive,
}: {
  row: StorageRow;
  checked: boolean;
  selectable: boolean;
  /** An archive is running: nothing else starts until it is through. */
  busy: boolean;
  onToggle: (workspaceId: string) => void;
  onArchive: (row: StorageRow) => void;
}) {
  const { t } = useTranslation();
  const { workspace } = row;
  const handleToggle = useCallback(() => onToggle(row.workspaceId), [onToggle, row.workspaceId]);
  const handleArchive = useCallback(() => onArchive(row), [onArchive, row]);
  const note = rowNote(t, row);

  return (
    <View
      style={[settingsStyles.row, settingsStyles.rowBorder, styles.row]}
      testID={`workspace-storage-row-${row.workspaceId}`}
    >
      <Checkbox
        checked={checked}
        disabled={!selectable}
        label={t("workspaceStorage.selectWorkspace", { name: workspace.name })}
        onPress={handleToggle}
        testID={`workspace-storage-select-${row.workspaceId}`}
      />
      <View style={styles.grow}>
        <Text style={settingsStyles.rowTitle} numberOfLines={1}>
          {workspace.name}
        </Text>
        <Text style={settingsStyles.rowHint} numberOfLines={1} ellipsizeMode="middle">
          {`${workspace.projectDisplayName} · ${row.path}`}
        </Text>
        {note ? <Text style={settingsStyles.rowHint}>{note}</Text> : null}
        {row.sharedPool ? (
          <Text
            style={settingsStyles.rowHint}
            testID={`workspace-storage-shared-hint-${row.workspaceId}`}
          >
            {t("workspaceStorage.shared.sharedHint")}
          </Text>
        ) : null}
      </View>
      <Text style={styles.size} testID={`workspace-storage-size-${row.workspaceId}`}>
        {rowSize(t, row)}
      </Text>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onPress={handleArchive}
        accessibilityLabel={t("workspaceStorage.archiveWorkspace", { name: workspace.name })}
        testID={`workspace-storage-archive-${row.workspaceId}`}
      >
        {t("workspaceStorage.archive")}
      </Button>
    </View>
  );
}

function rowSize(t: Translate, row: StorageRow): string {
  if (row.status === "pending") return t("workspaceStorage.measuring");
  if (row.bytes === null) return "—";
  return row.truncated
    ? t("workspaceStorage.atLeast", { size: bytes(row.bytes) })
    : bytes(row.bytes);
}

function rowNote(t: Translate, row: StorageRow): string | null {
  if (row.status === "missing") return t("workspaceStorage.missing");
  if (row.status === "failed") return t("workspaceStorage.failed");
  if (row.reclaimPath === null) return t("workspaceStorage.keepsFiles");
  return row.reclaimPath === row.path
    ? null
    : t("workspaceStorage.insideFolder", { folder: row.reclaimPath });
}

function Checkbox({
  checked,
  disabled,
  label,
  onPress,
  testID,
}: {
  checked: boolean;
  disabled: boolean;
  label: string;
  onPress: () => void;
  testID: string;
}) {
  const accessibilityState = useMemo(() => ({ checked, disabled }), [checked, disabled]);
  return (
    <Pressable
      style={[styles.checkbox, checked && styles.checkboxChecked, disabled && styles.disabled]}
      hitSlop={8}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={accessibilityState}
      aria-checked={checked}
      testID={testID}
    >
      {checked ? <ThemedCheck size={14} uniProps={accentForegroundIconColorMapping} /> : null}
    </Pressable>
  );
}

function SharedStorageCard({
  summary,
  maintenanceSupported,
  disabled,
  compacting,
  compactResult,
  compactError,
  onCompact,
  checking,
  doctorResult,
  doctorError,
  onDoctor,
}: {
  summary: SharedStorageSummary;
  maintenanceSupported: boolean;
  disabled: boolean;
  compacting: boolean;
  compactResult: readonly WorkspaceStorageCompactOutcome[] | null;
  compactError: string | null;
  onCompact: () => void;
  checking: boolean;
  doctorResult: readonly WorkspaceStorageDoctorOutcome[] | null;
  doctorError: string | null;
  onDoctor: () => void;
}) {
  const { t } = useTranslation();
  const subtitle =
    summary.activeWorkspaces === 1
      ? t("workspaceStorage.shared.subtitle", {
          workspaces: summary.activeWorkspaces,
        })
      : t("workspaceStorage.shared.subtitlePlural", {
          workspaces: summary.activeWorkspaces,
        });
  const savedLabel =
    summary.savedPercent !== null
      ? t("workspaceStorage.shared.dedupSavedWithPercent", {
          size: bytes(summary.savedBytes),
          percent: summary.savedPercent,
        })
      : bytes(summary.savedBytes);
  const doctorHealthy = doctorResult ? doctorResult.every((outcome) => outcome.ok) : true;

  return (
    <View style={[settingsStyles.card, styles.sharedCard]} testID="workspace-storage-shared-card">
      <View style={styles.sharedHeader}>
        <View style={styles.grow}>
          <Text style={settingsStyles.rowTitle}>{t("workspaceStorage.shared.title")}</Text>
          <Text style={settingsStyles.rowHint}>{subtitle}</Text>
        </View>
        {maintenanceSupported ? (
          <View style={styles.sharedActions}>
            <Button
              variant="outline"
              size="sm"
              leftIcon={HardDrive}
              loading={compacting}
              disabled={disabled || checking}
              onPress={onCompact}
              testID="workspace-storage-shared-compact"
            >
              {compacting
                ? t("workspaceStorage.shared.compacting")
                : t("workspaceStorage.shared.compact")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              leftIcon={ShieldCheck}
              loading={checking}
              disabled={disabled || compacting}
              onPress={onDoctor}
              testID="workspace-storage-shared-doctor"
            >
              {checking
                ? t("workspaceStorage.shared.checking")
                : t("workspaceStorage.shared.doctor")}
            </Button>
          </View>
        ) : null}
      </View>

      <View style={styles.sharedMetrics} testID="workspace-storage-shared-metrics">
        <View style={styles.sharedMetric}>
          <Text style={settingsStyles.rowHint}>{t("workspaceStorage.shared.logicalTotal")}</Text>
          <Text style={styles.sharedMetricValue} testID="workspace-storage-shared-logical">
            {bytes(summary.logicalBytes)}
          </Text>
        </View>
        <View style={styles.sharedMetric}>
          <Text style={settingsStyles.rowHint}>{t("workspaceStorage.shared.physicalUsage")}</Text>
          <Text style={styles.sharedMetricValue} testID="workspace-storage-shared-physical">
            {bytes(summary.physicalBytes)}
          </Text>
        </View>
        <View style={styles.sharedMetric}>
          <Text style={settingsStyles.rowHint}>{t("workspaceStorage.shared.dedupSaved")}</Text>
          <Text style={styles.sharedMetricValue} testID="workspace-storage-shared-saved">
            {savedLabel}
          </Text>
        </View>
        <View style={styles.sharedMetric}>
          <Text style={settingsStyles.rowHint}>{t("workspaceStorage.shared.reclaimable")}</Text>
          <Text style={styles.sharedMetricValue} testID="workspace-storage-shared-reclaimable">
            {bytes(summary.reusableBytes)}
          </Text>
        </View>
      </View>

      {summary.needsCompact ? (
        <Text style={settingsStyles.rowHint} testID="workspace-storage-shared-needs-compact">
          {t("workspaceStorage.shared.needsCompactHint")}
        </Text>
      ) : null}
      {compactError ? (
        <Text accessibilityRole="alert" style={settingsStyles.rowError}>
          {compactError}
        </Text>
      ) : null}
      {compactResult ? (
        <Text style={styles.feedbackText} testID="workspace-storage-shared-compact-result">
          {compactSummaryText(t, compactResult)}
        </Text>
      ) : null}
      {doctorError ? (
        <Text accessibilityRole="alert" style={settingsStyles.rowError}>
          {doctorError}
        </Text>
      ) : null}
      {doctorResult ? (
        <Text
          accessibilityRole={doctorHealthy ? undefined : "alert"}
          style={doctorHealthy ? styles.feedbackText : settingsStyles.rowError}
          testID="workspace-storage-shared-doctor-result"
        >
          {doctorSummaryText(t, doctorResult)}
        </Text>
      ) : null}
    </View>
  );
}

function compactSummaryText(
  t: Translate,
  outcomes: readonly WorkspaceStorageCompactOutcome[],
): string {
  const freed = outcomes.reduce((total, item) => total + item.freedBytes, 0);
  const before = outcomes.reduce((total, item) => total + item.physicalBytesBefore, 0);
  const after = outcomes.reduce((total, item) => total + item.physicalBytesAfter, 0);
  const busy = outcomes.reduce((total, item) => total + item.busyWorkspaces, 0);
  if (freed > 0 && busy > 0) {
    return t("workspaceStorage.shared.compactFreedWithBusy", {
      freed: bytes(freed),
      before: bytes(before),
      after: bytes(after),
      busy,
    });
  }
  if (freed > 0) {
    return t("workspaceStorage.shared.compactFreed", {
      freed: bytes(freed),
      before: bytes(before),
      after: bytes(after),
    });
  }
  if (busy > 0) {
    return t("workspaceStorage.shared.compactBusy", { busy });
  }
  return t("workspaceStorage.shared.compactAlreadyCompact", { after: bytes(after) });
}

function doctorSummaryText(
  t: Translate,
  outcomes: readonly WorkspaceStorageDoctorOutcome[],
): string {
  const failed = outcomes.filter((item) => !item.ok);
  if (failed.length === 0) {
    return t("workspaceStorage.shared.doctorAllOk");
  }
  // A pool's id means nothing to the user, so a failure without a message gets a general text.
  const messages = new Set(failed.map((item) => item.message?.trim()).filter(Boolean));
  if (messages.size === 0) {
    return t("workspaceStorage.shared.doctorIssuesUnspecified");
  }
  return t("workspaceStorage.shared.doctorIssues", { details: [...messages].join("; ") });
}

const styles = StyleSheet.create((theme) => ({
  notice: {
    paddingVertical: theme.spacing[4],
    paddingHorizontal: theme.spacing[3],
  },
  noticeText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  summary: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  row: {
    justifyContent: "flex-start",
    gap: theme.spacing[3],
  },
  // On a narrow screen the actions move below "Select all" instead of running off the edge.
  header: {
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  selectAll: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    flexWrap: "wrap",
    flexShrink: 1,
    marginLeft: "auto",
    gap: theme.spacing[3],
  },
  grow: {
    flex: 1,
    minWidth: 0,
  },
  size: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontVariant: ["tabular-nums"],
    textAlign: "right",
  },
  frees: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  checkboxChecked: {
    backgroundColor: theme.colors.accent,
    borderColor: theme.colors.accent,
  },
  disabled: {
    opacity: theme.opacity[50],
  },
  sharedCard: {
    padding: theme.spacing[3],
    gap: theme.spacing[3],
  },
  sharedHeader: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  sharedActions: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  sharedMetrics: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[4],
  },
  sharedMetric: {
    minWidth: 110,
    gap: 2,
  },
  sharedMetricValue: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  feedbackText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
