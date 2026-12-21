import { useLineDraft } from "./review-drafts";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FlatList, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  PanelLeft,
  Settings2,
  MessageSquare,
  CheckSquare,
  Square,
  ChevronRight,
  ChevronDown,
  ExternalLink,
} from "lucide-react-native";
import type { ParsedDiffFile } from "@ait/protocol/messages";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { Button } from "@/components/ui/button";
import { isWeb } from "@/constants/platform";
import { useChangesPreferences } from "@/hooks/use-changes-preferences";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useToast } from "@/contexts/toast-context";
import type { SplitDiffDisplayLine } from "@/utils/diff-layout";
import { themeColorWithAlpha } from "@/utils/color";
import type { PrPaneCheck } from "./data";
import type { PrTimelineEntry } from "./timeline";
import type { useChecks } from "./review-checks";
import { InlineActions, SubmitReview, useWriter } from "./review-write";
import { ReviewGap, SPLIT_GUTTER, UNIFIED_GUTTER } from "./review-gap";
import { Choice, ui, followLink } from "./review-ui";
import {
  containsHiddenLine,
  diffRows,
  reveal,
  splitSource,
  type Direction,
  type DiffRow,
  type Revealed,
} from "./review-diff";
import type { Summary, Discussion, Handoff, IssueMarker } from "./review-model";

interface Destination {
  path: string;
  line?: number;
  side?: string;
}
interface FilesProps {
  prNumber?: number;
  serverId: string;
  cwd: string;
  summary: Summary;
  wide: boolean;
  items: Discussion[];
  renderEntry: (entry: PrTimelineEntry) => ReactNode;
  focus?: Destination;
  checks: ReturnType<typeof useChecks>;
  choose: (check: PrPaneCheck) => void;
  dispatch: (request: Handoff) => void;
}
interface FileState {
  viewed?: boolean;
  collapsed?: boolean;
  expanded?: Revealed;
  all?: boolean;
  source?: string[];
}
interface Row {
  file: ParsedDiffFile;
  row?: DiffRow;
}
const labels = "workspace.git.pr.reviewPage";
const emptyFiles: ParsedDiffFile[] = [];

export function ReviewFiles(props: FilesProps) {
  const { serverId, cwd, summary, wide, items, renderEntry, checks, choose, dispatch, focus } =
    props;
  const { t } = useTranslation();
  const toast = useToast();
  const { theme } = useUnistyles();
  const client = useHostRuntimeClient(serverId);
  const supported = useSessionStore(
    (s) => s.sessions[serverId]?.serverInfo?.features?.checkoutPrDiff === true,
  );
  const queryClient = useQueryClient();
  const { preferences, updatePreferences } = useChangesPreferences();
  const [localHide, setLocalHide] = useState(false);
  const split = preferences.layout === "split";
  const hideWhitespace = localHide || preferences.hideWhitespace;
  const [tree, setTree] = useState(!split && wide);
  const [search, setSearch] = useState("");
  const [comments, setComments] = useState(false);
  const [settings, setSettings] = useState(false);
  const [states, setStates] = useState(new Map<string, FileState>());
  const [loading, setLoading] = useState(
    new Map<string, { index: number; direction: Direction }>(),
  );
  const [destination, setDestination] = useState<Destination>();
  const lineDraft = useLineDraft(serverId, summary);
  const { target, select: setTarget, body: note, setBody: setNote } = lineDraft;
  const list = useRef<FlatList<Row>>(null);
  const params = {
    cwd,
    prNumber: props.prNumber,
    expectedUrl: summary.url,
    headSha: summary.headSha,
    baseSha: summary.baseSha,
  };
  const queryKey = ["pr-files", serverId, params];
  const result = useQuery({
    queryKey,
    enabled: supported && !!client,
    retry: false,
    staleTime: Infinity,
    queryFn: async () => {
      if (!client) throw new Error(t("common.errors.daemonClientUnavailable"));
      const response = await client.checkoutPrDiff(params);
      if (response.error) throw new Error(response.error.message);
      return response;
    },
  });
  const files = result.data?.files ?? emptyFiles;
  const details = useQueries({
    queries: checks.failed.slice(0, 5).map((check) => checks.options(check)),
  });
  const markers: IssueMarker[] = [];
  details.forEach(({ data }, index) =>
    data?.annotations.forEach((annotation) => {
      if (annotation.path && annotation.startLine)
        markers.push({
          path: annotation.path,
          line: annotation.startLine,
          text: annotation.message ?? annotation.title ?? checks.failed[index].name,
          check: checks.failed[index],
        });
    }),
  );
  const threads = items.flatMap(({ entry, side }) =>
    entry.kind === "thread" && entry.location ? [{ entry, side, location: entry.location }] : [],
  );
  const rows = useMemo(() => {
    const output: Row[] = [];
    for (const file of files) {
      output.push({ file });
      const state = states.get(file.path);
      if (!state?.collapsed)
        for (const row of diffRows(file, {
          expanded: state?.expanded ?? {},
          source: state?.source,
          all: !!state?.all,
          split,
          hideWhitespace,
        }))
          output.push({ file, row });
    }
    return output;
  }, [files, states, split, hideWhitespace]);
  const update = (path: string, change: (s: FileState) => FileState) => {
    setStates((current) => new Map(current).set(path, change(current.get(path) ?? {})));
  };
  const expand = async (path: string, index: number, direction: Direction) => {
    if (!client || loading.has(path)) return;
    setLoading((current) => new Map(current).set(path, { index, direction }));
    try {
      const source = await queryClient.fetchQuery({
        queryKey: [...queryKey, path],
        staleTime: Infinity,
        retry: false,
        queryFn: async () => {
          const response = await client.checkoutPrDiff({ ...params, path });
          if (response.error || response.source === undefined)
            throw new Error(response.error?.message ?? t(`${labels}.unavailable`));
          // A few MB of blank lines could otherwise allocate millions of rows.
          const source = splitSource(response.source);
          if (source.length > 100_000) throw new Error(t(`${labels}.unavailable`));
          return source;
        },
      });
      update(path, (state) => ({
        ...state,
        source,
        collapsed: false,
        all: index < 0 || state.all,
        expanded: reveal(state.expanded ?? {}, index, direction),
      }));
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t(`${labels}.unavailable`));
    } finally {
      setLoading((current) => {
        const next = new Map(current);
        next.delete(path);
        return next;
      });
    }
  };
  const jump = (next: Destination) => {
    if (!wide) {
      setTree(false);
      setComments(false);
    }
    update(next.path, (state) => ({ ...state, collapsed: false }));
    setDestination(next);
  };
  useEffect(() => {
    if (focus) {
      if (!wide) {
        setTree(false);
        setComments(false);
      }
      setDestination(focus);
      update(focus.path, (state) => ({ ...state, collapsed: false }));
    }
  }, [focus, wide]);
  useEffect(() => {
    if (!destination || !rows.length) return;
    const index = rows.findIndex(
      ({ file, row }) =>
        file.path === destination.path &&
        (!destination.line ||
          (row?.kind === "line" &&
            (destination.side === "LEFT" ? row.left : row.right)?.lineNumber === destination.line)),
    );
    const { path, line, side } = destination;
    if (index < 0 && line) {
      const hidden = rows.find(
        ({ file, row }) => file.path === path && containsHiddenLine(row, line, side),
      )?.row;
      if (hidden?.kind === "gap") {
        if (loading.has(path)) return;
        setDestination(undefined);
        void expand(path, hidden.index, "all").then((opened) => {
          if (opened) setDestination((current) => current ?? destination);
        });
        return;
      }
    }
    const targetIndex = index >= 0 ? index : rows.findIndex(({ file }) => file.path === path);
    if (targetIndex >= 0)
      list.current?.scrollToIndex({ index: targetIndex, animated: false, viewPosition: 0.15 });
    setDestination(undefined);
  }, [rows, destination, loading]);
  const writer = useWriter();
  const isViewed = (path: string) =>
    states.get(path)?.viewed ?? summary.viewed?.includes(path) ?? false;
  const toggleViewed = async (path: string) => {
    const was = isViewed(path);
    const collapsed = states.get(path)?.collapsed;
    update(path, (s) => ({ ...s, viewed: !was, collapsed: !was }));
    if (writer && !(await writer.send({ action: was ? "unviewed" : "viewed", path }))) {
      update(path, (s) => ({ ...s, viewed: was, collapsed }));
    }
  };
  const viewed = files.filter((file) => isViewed(file.path)).length;
  const render = ({ item: { row, file } }: { item: Row }) => {
    const path = file.path;
    const state = states.get(path);
    const busy = loading.has(path);
    if (!row)
      return (
        <View style={styles.file}>
          <View style={ui.bar}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: !state?.collapsed }}
              style={[ui.row, wide ? ui.fill : styles.fullWidth]}
              onPress={() => update(path, (s) => ({ ...s, collapsed: !s.collapsed }))}
            >
              {state?.collapsed ? (
                <ChevronRight size={13} color={theme.colors.foregroundMuted} />
              ) : (
                <ChevronDown size={13} color={theme.colors.foregroundMuted} />
              )}
              <Text dataSet={CODE_SURFACE_DATASET} style={[ui.mono, styles.wrapCode]}>
                {file.oldPath ? file.oldPath + " → " : ""}
                {path}
              </Text>
            </Pressable>
            <Text style={ui.success}>+{file.additions}</Text>
            <Text style={ui.danger}>−{file.deletions}</Text>
            {wide && file.additions + file.deletions > 0 ? (
              <View style={styles.stats}>
                {Array.from({ length: 5 }, (_, i) => (
                  <View
                    key={i}
                    style={[
                      styles.block,
                      i < Math.round((5 * file.additions) / (file.additions + file.deletions))
                        ? styles.addBlock
                        : styles.deleteBlock,
                    ]}
                  />
                ))}
              </View>
            ) : null}
            {!file.isDeleted && !file.isNew && file.hunks.length && !state?.all ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onPress={() => void expand(path, -1, "all")}
              >
                {t(`${labels}.allLines`)}
              </Button>
            ) : null}
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: isViewed(path) }}
              disabled={writer?.busy}
              onPress={() => void toggleViewed(path)}
            >
              <View style={[ui.row, styles.viewed]}>
                {isViewed(path) ? (
                  <CheckSquare size={14} color={theme.colors.statusSuccess} />
                ) : (
                  <Square size={14} color={theme.colors.foregroundMuted} />
                )}
                <Text style={ui.text}>{t(`${labels}.viewed`)}</Text>
              </View>
            </Pressable>
          </View>
          {file.status === "binary" || file.status === "too_large" ? (
            <Text style={ui.muted}>{t(`${labels}.unavailable`)}</Text>
          ) : null}
        </View>
      );
    if (row.kind === "gap") {
      const pending = loading.get(path);
      return (
        <ReviewGap
          row={row}
          split={split}
          disabled={busy}
          pending={pending?.index === row.index ? pending.direction : undefined}
          expand={(direction) => void expand(path, row.index, direction)}
        />
      );
    }
    const left = row.left?.lineNumber,
      right = row.right?.lineNumber;
    const here = threads.filter(
      (thread) =>
        thread.location.path === path &&
        !thread.location.isOutdated &&
        thread.location.line != null &&
        thread.location.line === (thread.side === "LEFT" ? left : right),
    );
    const errors = markers.filter((marker) => marker.path === path && marker.line === right);
    const anchor = target?.side === "LEFT" ? row.left : row.right;
    const selected =
      target?.path === path && target.line === (target.side === "LEFT" ? left : right);
    const add = (side: "LEFT" | "RIGHT", line: number) => {
      setTarget({ side, path, line });
    };
    return (
      <View>
        <CodeRow row={row} split={split} add={add} />
        {errors.map(({ text, check }, index) => (
          <View
            style={[ui.pad, ui.card, ui.minus, styles.inline, split && wide && styles.rightNote]}
            key={index}
          >
            <Text style={ui.danger}>
              {check.name} · {text}
            </Text>
            <View style={ui.row}>
              <Button size="xs" onPress={() => choose(check)}>
                {t("workspace.git.pr.sections.checks")}
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={checks.busy}
                onPress={() => void checks.fix([check])}
              >
                {t(`${labels}.fix`)}
              </Button>
            </View>
          </View>
        ))}
        {here.map(({ entry, side }) => (
          <View
            style={[
              ui.card,
              styles.inline,
              split && wide && (side === "LEFT" ? styles.leftNote : styles.rightNote),
            ]}
            key={entry.id}
          >
            {renderEntry(entry)}
          </View>
        ))}
        {selected ? (
          <View
            style={[
              ui.card,
              ui.pad,
              styles.inline,
              styles.editor,
              split && wide && (target.side === "LEFT" ? styles.leftNote : styles.rightNote),
            ]}
          >
            <Text dataSet={CODE_SURFACE_DATASET} style={ui.mono}>
              {path}:{target.line}
            </Text>
            <TextInput
              testID="pr-line-draft"
              key={lineDraft.key}
              editable={!writer?.busy}
              multiline
              value={note}
              onChangeText={setNote}
              style={ui.input}
              placeholder={t("review.comment.placeholder")}
            />
            {anchor && anchor.hunkIndex >= 0 && target.line ? (
              <InlineActions
                key={path + target.side + target.line}
                line={target.line}
                side={target.side === "LEFT" ? "LEFT" : "RIGHT"}
                path={path}
                note={note}
                code={anchor.content}
                update={setNote}
                start={lineDraft.start}
                setStart={lineDraft.setStart}
                clear={lineDraft.clear}
              />
            ) : null}
            <View style={ui.wrap}>
              <Button
                size="xs"
                variant="ghost"
                onPress={() => {
                  setTarget(undefined);
                }}
              >
                {t("common.actions.cancel")}
              </Button>
              <Button
                size="xs"
                disabled={!note.trim()}
                onPress={() =>
                  dispatch({
                    kind: "review",
                    items: [
                      {
                        ...target,
                        body: note,
                        code: (target.side === "LEFT" ? row.left : row.right)?.content,
                      },
                    ],
                  })
                }
              >
                {t(`${labels}.delegate`)}
              </Button>
            </View>
          </View>
        ) : null}
      </View>
    );
  };
  const open = () => followLink(summary.url + "/files");
  if (!supported || result.error || !client)
    return (
      <View style={ui.pad}>
        <Text style={ui.muted}>{result.error?.message ?? t(`${labels}.unavailable`)}</Text>
        {result.error ? (
          <Button variant="outline" size="xs" onPress={() => void result.refetch()}>
            {t("common.actions.retry")}
          </Button>
        ) : null}
        <Button variant="outline" size="xs" onPress={open}>
          {t("workspace.git.pr.actions.openOn", { brand: "GitHub" })}
        </Button>
      </View>
    );
  const visibleFiles = files.filter((f) =>
    f.path.toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <View style={ui.fill}>
      <View style={ui.bar}>
        <Button
          size="xs"
          variant={tree ? "secondary" : "ghost"}
          leftIcon={PanelLeft}
          accessibilityLabel={t(`${labels}.files`)}
          onPress={() => {
            setTree(!tree);
            if (!wide) setComments(false);
          }}
        />
        <View style={ui.fill} />
        <Text style={ui.muted}>
          {viewed} / {files.length} {wide ? t(`${labels}.viewed`) : null}
        </Text>
        {wide ? (
          <View style={styles.track}>
            <View
              style={[
                styles.progress,
                {
                  width: files.length
                    ? (((100 * viewed) / files.length + "%") as `${number}%`)
                    : "0%",
                },
              ]}
            />
          </View>
        ) : null}
        {wide ? (
          <Button
            leftIcon={MessageSquare}
            variant={comments ? "secondary" : "outline"}
            size="xs"
            onPress={() => {
              setComments(!comments);
              if (!wide) setTree(false);
            }}
          >
            {t(`${labels}.comments`)} {threads.length}
          </Button>
        ) : null}{" "}
        <Button
          size="xs"
          variant="outline"
          leftIcon={Settings2}
          accessibilityLabel={t("workspace.git.actions.moreActions")}
          onPress={() => setSettings(!settings)}
        >
          {wide
            ? t(split ? "workspace.git.pr.reviewPage.split" : "workspace.git.pr.reviewPage.unified")
            : null}
        </Button>
        <SubmitReview />
      </View>
      {settings ? (
        <View style={ui.bar}>
          {!wide ? (
            <Button
              leftIcon={MessageSquare}
              variant={comments ? "secondary" : "outline"}
              size="xs"
              onPress={() => {
                setComments(!comments);
                if (!wide) setTree(false);
              }}
            >
              {t(`${labels}.comments`)} {threads.length}
            </Button>
          ) : null}{" "}
          <Button
            variant="ghost"
            size="xs"
            leftIcon={ExternalLink}
            accessibilityLabel={t("workspace.git.pr.actions.openOn", { brand: "GitHub" })}
            onPress={open}
          />
          <View style={ui.choices}>
            {(["unified", "split"] as const).map((layout) => (
              <Choice
                key={layout}
                active={preferences.layout === layout}
                onPress={() => {
                  void updatePreferences({ layout });
                  if (layout === "split") setTree(false);
                }}
                label={t(`${labels}.${layout}`)}
              />
            ))}
          </View>
          <View style={ui.choices}>
            <Choice
              active={!hideWhitespace}
              label={t("workspace.git.diff.showWhitespace")}
              onPress={() => {
                setLocalHide(false);
                void updatePreferences({ hideWhitespace: false });
              }}
            />
            <Choice
              active={preferences.hideWhitespace && !localHide}
              label={t("workspace.git.diff.hideWhitespace")}
              onPress={() => {
                setLocalHide(false);
                void updatePreferences({ hideWhitespace: true });
              }}
            />
            <Choice
              active={localHide}
              label={t(`${labels}.whitespacePr`)}
              onPress={() => setLocalHide(true)}
            />
          </View>
        </View>
      ) : null}
      {result.data?.diffTooLarge ? (
        <Text style={ui.warning}>{t(`${labels}.truncated`)}</Text>
      ) : null}
      <View style={[ui.fill, styles.columns]}>
        {tree ? (
          <ScrollView style={wide ? styles.tree : ui.fill} contentContainerStyle={ui.pad}>
            <TextInput
              style={ui.input}
              value={search}
              onChangeText={setSearch}
              placeholder={t("common.placeholders.search")}
            />
            {visibleFiles.map((file, index) => {
              const directory = file.path.slice(0, file.path.lastIndexOf("/") + 1);
              const prev = visibleFiles[index - 1]?.path;
              const count = threads.filter((item) => item.location.path === file.path).length;
              const errors = markers.filter((item) => item.path === file.path).length;
              return (
                <View key={file.path} style={ui.column}>
                  {directory &&
                  (!prev || prev.slice(0, prev.lastIndexOf("/") + 1) !== directory) ? (
                    <Text numberOfLines={1} ellipsizeMode="head" style={ui.muted}>
                      {directory}
                    </Text>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => jump({ path: file.path })}
                    style={ui.row}
                  >
                    <Text style={file.isNew ? ui.success : file.isDeleted ? ui.danger : ui.muted}>
                      {file.isNew ? "A" : file.isDeleted ? "D" : file.oldPath ? "R" : "M"}
                    </Text>
                    <Text numberOfLines={1} style={[ui.text, ui.fill]}>
                      {file.path.slice(directory.length)}
                    </Text>
                    {errors ? <Text style={ui.danger}>× {errors}</Text> : null}
                    {count ? <Text style={ui.muted}>{count}</Text> : null}
                  </Pressable>
                </View>
              );
            })}
          </ScrollView>
        ) : null}
        <FlatList
          ref={list}
          style={[ui.fill, !wide && (tree || comments) && styles.hidden]}
          contentContainerStyle={wide ? styles.diffContent : undefined}
          data={rows}
          renderItem={render}
          keyExtractor={keyForRow}
          initialNumToRender={36}
          onScrollToIndexFailed={({ index, averageItemLength }) =>
            list.current?.scrollToOffset({ offset: index * averageItemLength, animated: false })
          }
          ListEmptyComponent={
            <Text style={[ui.pad, ui.muted]}>
              {t(result.isLoading ? "common.states.loading" : "common.empty.noResults")}
            </Text>
          }
        />
        {comments ? (
          <ScrollView style={wide ? styles.comments : ui.fill} contentContainerStyle={ui.pad}>
            {threads.map(({ entry, location, side }) => (
              <View key={entry.id} style={ui.column}>
                {renderEntry(entry)}
                {!location.isOutdated ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onPress={() => jump({ path: location.path, line: location.line, side })}
                  >
                    {t(`${labels}.inFiles`)}
                  </Button>
                ) : null}
              </View>
            ))}
            {!threads.length ? (
              <Text style={ui.muted}>{t("workspace.git.pr.empty.noActivity")}</Text>
            ) : null}
          </ScrollView>
        ) : null}
      </View>
    </View>
  );
}

function keyForRow({ file, row }: Row) {
  return JSON.stringify([
    file.path,
    !row ? "file" : row.kind === "gap" ? row.index : [row.left?.lineNumber, row.right?.lineNumber],
  ]);
}

function CodeRow({
  row,
  split,
  add,
}: {
  row: Extract<DiffRow, { kind: "line" }>;
  split: boolean;
  add: (side: "LEFT" | "RIGHT", line: number) => void;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const syntax: Record<string, string> = theme.colors.syntax;
  const { left, right, changed } = row;
  const gutter = (cell: SplitDiffDisplayLine | null) => (
    <Pressable
      testID={cell?.lineNumber ? "pr-gutter-" + cell.side + "-" + cell.lineNumber : undefined}
      style={[styles.gutter, split && styles.splitGutter]}
      disabled={!cell?.lineNumber}
      accessibilityRole="button"
      accessibilityLabel={t("review.comment.add") + " " + (cell?.lineNumber ?? "")}
      onPress={() =>
        cell?.lineNumber && add(cell.side === "old" ? "LEFT" : "RIGHT", cell.lineNumber)
      }
    >
      {({ hovered }) => (
        <Text style={[ui.muted, styles.line]}>
          {hovered && cell?.lineNumber ? "+" : cell?.lineNumber}
        </Text>
      )}
    </Pressable>
  );
  const code = (cell: SplitDiffDisplayLine | null) => {
    if (!cell) return null;
    const plus = cell.type === "add",
      minus = cell.type === "remove";
    const end = changed?.[minus ? 1 : 2] ?? 0;
    return (
      <Text selectable style={[ui.mono, styles.code]}>
        {plus ? "+ " : minus ? "− " : "  "}
        {changed ? (
          <>
            {cell.content.slice(0, changed[0])}
            <Text style={minus ? styles.deleted : styles.added}>
              {cell.content.slice(changed[0], end)}
            </Text>
            {cell.content.slice(end)}
          </>
        ) : cell.tokens?.length ? (
          cell.tokens.map(({ text, style }, i) => (
            <Text key={i} style={{ color: style ? syntax[style] : theme.colors.foreground }}>
              {text}
            </Text>
          ))
        ) : (
          cell.content
        )}
      </Text>
    );
  };
  return (
    <View dataSet={CODE_SURFACE_DATASET} style={styles.columns}>
      {split ? (
        <>
          <View style={[styles.half, left?.type === "remove" && ui.minus]}>
            {gutter(left)}
            {code(left)}
          </View>
          <View style={[styles.half, styles.divider, right?.type === "add" && ui.plus]}>
            {gutter(right)}
            {code(right)}
          </View>
        </>
      ) : (
        <View style={[styles.half, !right && ui.minus, !left && ui.plus]}>
          {gutter(left)}
          {gutter(right)}
          {code(right ?? left)}
        </View>
      )}
    </View>
  );
}

const codeWrapping = isWeb
  ? { whiteSpace: "pre-wrap" as const, overflowWrap: "anywhere" as const }
  : {};
const styles = StyleSheet.create((theme) => ({
  fullWidth: { width: "100%" },
  wrapCode: { minWidth: 0, ...codeWrapping },
  columns: { flexDirection: "row" },
  inline: { marginVertical: 6, marginHorizontal: 8 },
  editor: { borderColor: themeColorWithAlpha(theme.colors.link, 0.42) },
  leftNote: { marginRight: "50%" },
  rightNote: { marginLeft: "50%" },
  stats: { flexDirection: "row", gap: 2 },
  block: { width: 7, height: 7, borderRadius: 2 },
  addBlock: { backgroundColor: theme.colors.statusSuccess },
  deleteBlock: { backgroundColor: theme.colors.statusDanger },
  track: {
    height: 5,
    width: 72,
    borderRadius: 3,
    backgroundColor: theme.colors.surface2,
    overflow: "hidden",
  },
  progress: { height: 5, backgroundColor: theme.colors.statusSuccess },
  diffContent: { paddingHorizontal: 14, paddingBottom: 20 },
  viewed: {
    borderRadius: 6,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    paddingHorizontal: 8,
    paddingVertical: 4,
    gap: 5,
  },
  tree: { width: 220, flexGrow: 0, borderRightWidth: 1, borderColor: theme.colors.border },
  comments: { width: 290, flexGrow: 0, borderLeftWidth: 1, borderColor: theme.colors.border },
  file: {
    backgroundColor: theme.colors.surface1,
    marginTop: 12,
    borderTopWidth: 1,
    borderTopLeftRadius: 9,
    borderTopRightRadius: 9,
    borderColor: theme.colors.border,
  },
  hidden: { display: "none" },
  gutter: { width: UNIFIED_GUTTER, alignItems: "flex-end", paddingRight: 9 },
  splitGutter: { width: SPLIT_GUTTER, paddingRight: 6 },
  line: { fontFamily: theme.fontFamily.mono, fontSize: 11, lineHeight: 20 },
  code: { fontSize: 12, lineHeight: 20, flex: 1, minWidth: 0, ...codeWrapping },
  half: { flexDirection: "row", flex: 1, minWidth: 0 },
  divider: { borderLeftWidth: 1, borderColor: theme.colors.border },
  added: { backgroundColor: themeColorWithAlpha(theme.colors.statusSuccess, 0.3) },
  deleted: { backgroundColor: themeColorWithAlpha(theme.colors.statusDanger, 0.28) },
}));
