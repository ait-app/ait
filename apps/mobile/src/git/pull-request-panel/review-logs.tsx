import { useMemo, useRef, useState, type ReactNode } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import {
  ArrowDown,
  ArrowUp,
  ArrowLeft,
  CircleAlert,
  Copy,
  Search,
  TriangleAlert,
  X,
} from "lucide-react-native";
import * as Clipboard from "expo-clipboard";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { useToast } from "@/contexts/toast-context";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { themeColorWithAlpha } from "@/utils/color";
import { parseLog } from "./review-log-model";
import { followLink, ui, useGithubText } from "./review-ui";

export type JobReading = { view?: "steps" | "log"; offset?: number; stepsOffset?: number };

function highlight(text: string, needle: string) {
  if (!needle) return text;
  const pos = text.toLowerCase().indexOf(needle);
  if (pos < 0) return text;
  return (
    <>
      {text.slice(0, pos)}
      <Text style={styles.match}>{text.slice(pos, pos + needle.length)}</Text>
      {text.slice(pos + needle.length)}
    </>
  );
}

export function ActionLog({
  log,
  reading,
  failed,
  truncated,
  url,
  children,
}: {
  log: string;
  reading: JobReading;
  failed: boolean;
  truncated?: boolean;
  url: string;
  children: ReactNode;
}) {
  const { theme } = useUnistyles();
  const tr = useGithubText();
  const toast = useToast();
  const scroll = useRef<ScrollView>(null);
  const offsets = useRef(new Map<number, number>());
  const initial = useRef(reading.offset ?? 0);
  const restore = useRef(initial.current > 0);
  const beforeJump = useRef<number | undefined>(undefined);
  const filteredPosition = useRef(0);
  const [search, setSearch] = useState<string>();
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [cursor, setCursor] = useState<number>();
  const lines = useMemo(() => parseLog(log), [log]);
  const problems = lines.filter((line) => line.kind === "error" || line.kind === "warning");
  const errors = problems.filter((line) => line.kind === "error");
  const visible = onlyProblems ? problems : lines;
  const needle = search?.toLowerCase() ?? "";
  const matches = needle
    ? visible.filter(
        (line) => line.text.toLowerCase().includes(needle) || line.time?.includes(needle),
      )
    : [];
  const position = matches.findIndex((line) => line.number === cursor);
  const icon = { size: 14, color: theme.colors.foregroundMuted };
  const copy = async () => {
    try {
      if (await Clipboard.setStringAsync(log)) {
        toast.show(tr("Log copied", "日志已复制"), { variant: "success" });
        return;
      }
    } catch {
      /* Clipboard access may be unavailable on web. */
    }
    toast.error(tr("Unable to copy log", "无法复制日志"));
  };
  function move(number: number) {
    beforeJump.current ??= reading.offset ?? 0;
    setCursor(number);
    scroll.current?.scrollTo({
      y: Math.max(0, (offsets.current.get(number) ?? 0) - 20),
      animated: false,
    });
  }
  function find(delta: number) {
    if (!matches.length) return;
    const next =
      position < 0
        ? delta > 0
          ? 0
          : matches.length - 1
        : (position + delta + matches.length) % matches.length;
    move(matches[next].number);
  }
  return (
    <View style={ui.fill}>
      <View style={[ui.row, styles.tools]}>
        {search !== undefined ? (
          <>
            <TextInput
              testID="pr-log-search"
              style={[ui.text, ui.fill]}
              autoFocus
              value={search}
              placeholder={tr("Find in log", "查找日志")}
              placeholderTextColor={theme.colors.foregroundMuted}
              onChangeText={(value) => {
                setSearch(value);
                setCursor(undefined);
              }}
              onSubmitEditing={() => find(1)}
              blurOnSubmit={false}
              onKeyPress={(e) => {
                if (e.nativeEvent.key === "Escape") setSearch(undefined);
              }}
            />
            <Text style={ui.muted}>
              {position + 1}/{matches.length}
            </Text>
            <ToolbarButton
              compact
              label={tr("Previous match", "上一处匹配")}
              disabled={!matches.length}
              onPress={() => find(-1)}
            >
              <ArrowUp {...icon} />
            </ToolbarButton>
            <ToolbarButton
              compact
              testID="pr-log-next"
              label={tr("Next match", "下一处匹配")}
              disabled={!matches.length}
              onPress={() => find(1)}
            >
              <ArrowDown {...icon} />
            </ToolbarButton>
            <ToolbarButton
              compact
              label={tr("Close search", "关闭查找")}
              onPress={() => setSearch(undefined)}
            >
              <X {...icon} />
            </ToolbarButton>
          </>
        ) : (
          <>
            <Text style={[ui.muted, ui.fill]} numberOfLines={1}>
              {onlyProblems
                ? tr("Warnings & errors", "警告和错误")
                : truncated
                  ? tr("Last " + lines.length + " lines", "末尾 " + lines.length + " 行")
                  : tr(lines.length + " lines", lines.length + " 行")}
            </Text>
            {beforeJump.current !== undefined ? (
              <ToolbarButton
                compact
                label={tr("Return to reading position", "返回阅读位置")}
                onPress={() => {
                  scroll.current?.scrollTo({ y: beforeJump.current ?? 0, animated: false });
                  beforeJump.current = undefined;
                  setCursor(undefined);
                }}
              >
                <ArrowLeft {...icon} />
              </ToolbarButton>
            ) : null}
            {errors.length ? (
              <ToolbarButton
                compact
                label={tr("Next error", "定位下一处错误")}
                onPress={() =>
                  move((errors.find((line) => line.number > (cursor ?? 0)) ?? errors[0]).number)
                }
              >
                <View style={[ui.row, styles.count]}>
                  <CircleAlert size={14} color={theme.colors.statusDanger} />
                  <Text style={ui.danger}>{errors.length}</Text>
                </View>
              </ToolbarButton>
            ) : null}
            {problems.length ? (
              <ToolbarButton
                compact
                selected={onlyProblems}
                label={tr("Warnings and errors only", "只看警告和错误")}
                onPress={() => {
                  if (!onlyProblems) filteredPosition.current = reading.offset ?? 0;
                  else {
                    initial.current = filteredPosition.current;
                    restore.current = initial.current > 0;
                  }
                  setOnlyProblems(!onlyProblems);
                  setCursor(undefined);
                  beforeJump.current = undefined;
                  if (!onlyProblems) scroll.current?.scrollTo({ y: 0, animated: false });
                }}
              >
                <View style={[ui.row, styles.count]}>
                  <TriangleAlert size={14} color={theme.colors.statusWarning} />
                  <Text style={ui.warning}>{problems.length - errors.length}</Text>
                </View>
              </ToolbarButton>
            ) : null}
            <ToolbarButton
              compact
              testID="pr-log-find"
              label={tr("Find in log", "查找日志")}
              onPress={() => setSearch("")}
            >
              <Search {...icon} />
            </ToolbarButton>
            <ToolbarButton compact label={tr("Copy log", "复制日志")} onPress={() => void copy()}>
              <Copy {...icon} />
            </ToolbarButton>
          </>
        )}
      </View>
      <ScrollView
        ref={scroll}
        style={ui.fill}
        testID="pr-action-output"
        scrollEventThrottle={1}
        onContentSizeChange={(_, h) => {
          if (restore.current && h > initial.current) {
            restore.current = false;
            scroll.current?.scrollTo({ y: initial.current, animated: false });
          }
        }}
        onScroll={(e) => {
          // Web can deliver the final scroll event after the detached view has reset to zero.
          if (scroll.current && !onlyProblems) reading.offset = e.nativeEvent.contentOffset.y;
        }}
      >
        {failed && !errors.length ? (
          <Text accessibilityRole="link" style={styles.hint} onPress={() => followLink(url)}>
            {tr(
              "No error marker in this excerpt · Open full log on GitHub",
              "当前片段未找到错误标记 · 在 GitHub 查看完整日志",
            )}
          </Text>
        ) : null}
        {visible.map((line) => (
          <View
            key={line.number}
            testID={"pr-log-line-" + line.number}
            onLayout={(e) => {
              offsets.current.set(line.number, e.nativeEvent.layout.y);
            }}
            style={[
              ui.row,
              styles.line,
              line.kind === "error" && ui.minus,
              line.kind === "group" && styles.section,
              line.number === cursor && styles.match,
            ]}
          >
            <Text dataSet={CODE_SURFACE_DATASET} style={[ui.mono, styles.gutter]}>
              {line.number}
            </Text>
            <Text
              selectable
              dataSet={CODE_SURFACE_DATASET}
              style={[ui.mono, ui.fill, styles.body, styles[line.kind]]}
            >
              {line.time ? (
                <Text style={styles.time}>
                  {highlight(line.time, needle)}
                  {"  "}
                </Text>
              ) : null}
              {highlight(line.text, needle)}
            </Text>
          </View>
        ))}
        {children}
      </ScrollView>
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  tools: {
    paddingHorizontal: 10,
    height: 34,
    gap: 6,
    backgroundColor: theme.colors.surface1,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  count: { gap: 4, paddingHorizontal: 4 },
  line: { paddingHorizontal: 8, alignItems: "flex-start", minHeight: 20 },
  gutter: {
    fontSize: 11,
    lineHeight: 20,
    width: 29,
    textAlign: "right",
    color: theme.colors.foregroundMuted,
  },
  time: { color: theme.colors.foregroundMuted, fontWeight: "400", fontSize: 11 },
  body: { lineHeight: 20 },
  plain: { color: theme.colors.foreground },
  error: { color: theme.colors.statusDanger },
  warning: { color: theme.colors.statusWarning },
  group: { color: theme.colors.link, fontWeight: "600" },
  command: { color: theme.colors.statusDotRunning },
  section: { backgroundColor: themeColorWithAlpha(theme.colors.link, 0.08) },
  match: { backgroundColor: themeColorWithAlpha(theme.colors.statusWarning, 0.28) },
  hint: { color: theme.colors.link, padding: 8, fontSize: 12 },
}));
