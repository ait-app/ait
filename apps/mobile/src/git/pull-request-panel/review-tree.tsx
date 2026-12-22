import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { useMemo, useState, type ReactNode } from "react";
import { Text, View, Pressable, TextInput, ScrollView } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import type { ParsedDiffFile } from "@ait/protocol/messages";
import { Folder, FolderOpen, File, ChevronDown, ChevronRight } from "lucide-react-native";
import { themeColorWithAlpha } from "@/utils/color";
import { ui, useGithubText } from "./review-ui";
import { fileTree, middlePath, type TreeItem } from "./review-tree-model";

export function FilePath({ path }: { path: string }) {
  const [width, setWidth] = useState(0);
  return (
    <View style={ui.fill} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <Text
        dataSet={CODE_SURFACE_DATASET}
        numberOfLines={1}
        accessibilityLabel={path}
        style={ui.mono}
      >
        {middlePath(path, Math.floor(width / 7.6))}
      </Text>
    </View>
  );
}

export function ReviewTree({
  files,
  select,
  indicators,
}: {
  files: ParsedDiffFile[];
  select: (path: string) => void;
  indicators: (path: string) => ReactNode;
}) {
  const tr = useGithubText();
  const {
    theme: { colors },
  } = useUnistyles();
  const [filter, setFilter] = useState("");
  const [closed, setClosed] = useState(new Set<string>());
  const tree = useMemo(() => fileTree(files, filter), [files, filter]);
  const toggle = (path: string) => {
    const next = new Set(closed);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setClosed(next);
  };
  function render(nodes: Map<string, TreeItem<ParsedDiffFile>>, depth = 0): ReactNode {
    return Array.from(nodes)
      .sort(([, a], [, b]) => Number(!!a.file) - Number(!!b.file) || a.name.localeCompare(b.name))
      .map(([key, { file, path, name, children }]) => {
        const open = !!filter.trim() || !closed.has(path);
        const Arrow = open ? ChevronDown : ChevronRight;
        const Icon = file ? File : open ? FolderOpen : Folder;
        const color = file?.isNew
          ? colors.statusSuccess
          : file?.isDeleted
            ? colors.statusDanger
            : colors.statusWarning;
        return (
          <View key={key}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={file ? {} : { expanded: open }}
              accessibilityLabel={path}
              style={({ hovered }) => [
                s.item,
                { paddingLeft: Math.min(depth, 9) * 12 + (file ? 21 : 4) },
                hovered && ui.active,
              ]}
              onPress={() => (file ? select(path) : toggle(path))}
            >
              {!file ? <Arrow size={13} color={colors.foregroundMuted} /> : null}
              <Icon size={15} color={file ? colors.foregroundMuted : colors.link} />
              <Text numberOfLines={1} style={[ui.fill, ui.text]}>
                {name}
              </Text>
              {file ? (
                <>
                  {indicators(path)}
                  <Text
                    style={[s.status, { color, backgroundColor: themeColorWithAlpha(color, 0.14) }]}
                  >
                    {file.isNew ? "+" : file.isDeleted ? "−" : "•"}
                  </Text>
                </>
              ) : null}
            </Pressable>
            {!file && open ? render(children, depth + 1) : null}
          </View>
        );
      });
  }
  const label = tr("Filter files…", "筛选文件…");
  return (
    <View style={[ui.fill, s.tree]}>
      <TextInput
        value={filter}
        onChangeText={setFilter}
        style={[ui.input, s.search]}
        accessibilityLabel={label}
        placeholder={label}
        placeholderTextColor={colors.foregroundMuted}
      />
      <ScrollView style={ui.fill}>
        {tree.size ? (
          render(tree)
        ) : (
          <Text style={ui.muted}>{tr("No matching files", "没有匹配的文件")}</Text>
        )}
      </ScrollView>
    </View>
  );
}
const s = StyleSheet.create(() => ({
  tree: { padding: 8, gap: 7 },
  search: { height: 30 },
  item: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 5,
    minHeight: 28,
    gap: 4,
    paddingRight: 5,
  },
  status: {
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 16,
    width: 16,
    textAlign: "center",
    borderRadius: 3,
  },
}));
