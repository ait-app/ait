import { Text, View, Pressable } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { isWeb } from "@/constants/platform";
import { themeColorWithAlpha } from "@/utils/color";
import { tokenizeToLines } from "@/utils/highlight-cache";
import type { SplitDiffDisplayLine } from "@/utils/diff-layout";
import type { DiffRow } from "./review-diff";
import { SPLIT_GUTTER, UNIFIED_GUTTER } from "./review-gap";
import { ui } from "./review-ui";

export function ThreadPatch({ patch, path }: { patch: string; path?: string }) {
  const lines = patch.split("\n");
  const header = lines[0]?.startsWith("@@") ? lines.shift() : undefined;
  const start = header?.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
  let old = Number(start?.[1]),
    next = Number(start?.[2]);
  const rows = lines
    .flatMap((line) => {
      if (!line || line.startsWith("\\")) return [];
      const sign = line[0];
      const left = sign !== "+" ? old++ : null;
      const right = sign !== "-" ? next++ : null;
      return [{ left, right, content: ["+", "-", " "].includes(sign) ? line.slice(1) : line }];
    })
    .slice(-5);
  const tokens = tokenizeToLines(
    rows.map((r) => r.content).join("\n"),
    path?.split(".").pop() ?? null,
  );
  return (
    <View dataSet={CODE_SURFACE_DATASET}>
      {header ? (
        <View style={[ui.row, ui.hunk, { paddingVertical: 4 }]}>
          <Text style={[ui.mono, { width: UNIFIED_GUTTER * 2, textAlign: "center" }]}>··· ···</Text>
          <Text style={[ui.mono, ui.fill]} numberOfLines={1}>
            {header}
          </Text>
        </View>
      ) : null}
      {rows.map(({ left, right, content }, i) => {
        const base = {
          content,
          hunkIndex: 0,
          lineIndex: i,
          tokens: tokens?.[i],
          reviewTarget: null,
        };
        return (
          <CodeRow
            key={i}
            split={false}
            row={{
              kind: "line",
              left:
                left === null
                  ? null
                  : {
                      ...base,
                      lineNumber: start ? left : null,
                      side: "old",
                      type: right === null ? "remove" : "context",
                    },
              right:
                right === null
                  ? null
                  : {
                      ...base,
                      lineNumber: start ? right : null,
                      side: "new",
                      type: left === null ? "add" : "context",
                    },
            }}
          />
        );
      })}
    </View>
  );
}

export function CodeRow({
  row,
  split,
  add,
}: {
  row: Extract<DiffRow, { kind: "line" }>;
  split: boolean;
  add?: (side: "LEFT" | "RIGHT", line: number) => void;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const syntax: Record<string, string> = theme.colors.syntax;
  const { left, right, changed } = row;
  const gutter = (cell: SplitDiffDisplayLine | null) => (
    <Pressable
      testID={
        add && cell?.lineNumber ? "pr-gutter-" + cell.side + "-" + cell.lineNumber : undefined
      }
      style={[
        styles.gutter,
        split && styles.splitGutter,
        (cell ?? (!split ? (left ?? right) : null))?.type === "add" && styles.added,
        (cell ?? (!split ? (left ?? right) : null))?.type === "remove" && styles.deleted,
      ]}
      disabled={!add || !cell?.lineNumber}
      accessibilityRole={add ? "button" : undefined}
      accessibilityLabel={
        add ? t("review.comment.add") + " " + (cell?.lineNumber ?? "") : undefined
      }
      onPress={() =>
        cell?.lineNumber && add?.(cell.side === "old" ? "LEFT" : "RIGHT", cell.lineNumber)
      }
    >
      {({ hovered }) => (
        <Text style={[ui.muted, styles.line]}>
          {add && hovered && cell?.lineNumber ? "+" : cell?.lineNumber}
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
      <>
        <Text style={[ui.mono, styles.sign]}>{plus ? "+" : minus ? "−" : ""}</Text>
        <Text selectable style={[ui.mono, styles.code]}>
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
      </>
    );
  };
  return (
    <View dataSet={CODE_SURFACE_DATASET} style={styles.columns}>
      {split ? (
        <>
          <View style={[styles.half, !left && styles.blank, left?.type === "remove" && ui.minus]}>
            {gutter(left)}
            {code(left)}
          </View>
          <View
            style={[
              styles.half,
              !right && styles.blank,
              styles.divider,
              right?.type === "add" && ui.plus,
            ]}
          >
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
  sign: { width: 15, fontSize: 12, lineHeight: 20 },
  columns: { flexDirection: "row" },
  gutter: { width: UNIFIED_GUTTER, alignItems: "flex-end", paddingRight: 9 },
  splitGutter: { width: SPLIT_GUTTER, paddingRight: 6 },
  line: { fontFamily: theme.fontFamily.mono, fontSize: 12, lineHeight: 20 },
  code: { fontSize: 12, lineHeight: 20, flex: 1, minWidth: 0, ...codeWrapping },
  blank: { backgroundColor: theme.colors.surface1 },
  half: { flexDirection: "row", flex: 1, minWidth: 0 },
  divider: { borderLeftWidth: 1, borderColor: theme.colors.border },
  added: { backgroundColor: themeColorWithAlpha(theme.colors.statusSuccess, 0.3) },
  deleted: { backgroundColor: themeColorWithAlpha(theme.colors.statusDanger, 0.28) },
}));
