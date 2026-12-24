import { useState, useEffect } from "react";
import { Text, View, TextInput, Pressable } from "react-native";
import { Check } from "lucide-react-native";
import { useUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { Avatar, Label } from "./review-shared";
import { ui, useGithubText } from "./review-ui";
import { useReviewPageData } from "./review-browse";
import type { Summary } from "./review-model";
import type { Source } from "./github-queries";

export type OptionField = "reviewers" | "assignees" | "labels";
export function ReviewOptions({
  source,
  field,
  summary,
  disabled,
  save,
}: {
  source: Source;
  field: OptionField;
  summary: Summary;
  disabled: boolean;
  save: (change: { addNames: string[]; removeNames: string[] }) => void;
}) {
  const tr = useGithubText();
  const {
    theme: { colors, fontFamily },
  } = useUnistyles();
  const [initial] = useState(() =>
    field === "labels"
      ? summary.labels.map((l) => l.name)
      : field === "assignees"
        ? summary.assignees
        : Object.keys(summary.reviewers).filter((name) => summary.reviewers[name] === "PENDING"),
  );
  const [selected, setSelected] = useState(initial);
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  const [pages, setPages] = useState<string[]>([]);
  useEffect(() => {
    if (term === query) return;
    const timer = setTimeout(() => {
      setPages([]);
      setQuery(term);
    }, 220);
    return () => clearTimeout(timer);
  }, [term, query]);
  const { data, error, isFetching, refetch } = useReviewPageData<{ name: string; color?: string }>(
    source,
    { url: summary.url, action: "choices", field, query, cursor: pages.at(-1) },
  );
  const options = new Map<string, string | undefined>();
  if (!pages.length)
    for (const name of selected)
      if (name.toLowerCase().includes(query.toLowerCase()))
        options.set(name, summary.labels.find((l) => l.name === name)?.color);
  for (const item of data?.items ?? [])
    if (item?.name && (field !== "reviewers" || item.name !== summary.author))
      options.set(item.name, item.color);
  const next = data?.next;
  return (
    <View testID={"gh-choices-" + field} style={{ gap: 6 }}>
      <TextInput
        autoFocus
        testID="gh-choice-search"
        value={term}
        onChangeText={setTerm}
        maxLength={80}
        placeholder={
          field === "labels" ? tr("Filter labels…", "筛选标签…") : tr("Find a user…", "搜索用户…")
        }
        placeholderTextColor={colors.foregroundMuted}
        style={ui.input}
      />
      {error ? (
        <Button size="xs" variant="ghost" onPress={() => void refetch()}>
          {tr("Retry", "重试")}
        </Button>
      ) : null}
      {!options.size && !error ? (
        <Text style={ui.muted}>
          {isFetching ? tr("Loading…", "加载中…") : tr("No matches", "暂无匹配项")}
        </Text>
      ) : null}
      {[...options].map(([name, color]) => {
        const on = selected.includes(name);
        return (
          <Pressable
            key={name}
            accessibilityRole="checkbox"
            accessibilityLabel={name}
            accessibilityState={{ checked: on }}
            style={({ hovered }) => [
              ui.row,
              { minHeight: 32, paddingHorizontal: 6, borderRadius: 5 },
              hovered && ui.active,
            ]}
            onPress={() =>
              setSelected(on ? selected.filter((value) => value !== name) : [...selected, name])
            }
          >
            <View style={{ width: 16 }}>
              {on ? <Check color={colors.foreground} size={15} /> : null}
            </View>
            {field === "labels" ? (
              <Label name={name} color={color} />
            ) : (
              <>
                <Avatar size={23} login={name} />
                <Text style={[ui.strong, { fontFamily: fontFamily.ui }]}>{name}</Text>
              </>
            )}
          </Pressable>
        );
      })}
      <View style={ui.wrap}>
        {pages.length ? (
          <Button size="xs" variant="ghost" onPress={() => setPages(pages.slice(0, -1))}>
            {tr("Previous", "上一页")}
          </Button>
        ) : null}
        {next ? (
          <Button size="xs" variant="ghost" onPress={() => setPages([...pages, next])}>
            {tr("Next", "下一页")}
          </Button>
        ) : null}
        <View style={ui.fill} />
        <Button
          testID="gh-choices-save"
          size="sm"
          disabled={disabled}
          onPress={() =>
            save({
              addNames: selected.filter((name) => !initial.includes(name)),
              removeNames: initial.filter((name) => !selected.includes(name)),
            })
          }
        >
          {tr("Apply", "应用")}
        </Button>
      </View>
    </View>
  );
}
