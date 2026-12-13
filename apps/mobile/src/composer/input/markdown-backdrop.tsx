import { useMemo, type ReactNode } from "react";
import { Text, View, type TextLayoutEvent, type TextProps } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useStore, type StoreApi } from "zustand";
import { draftMarks } from "@/utils/message-markdown";

/**
 * Reuse the native line counter as a backdrop. Only the backgrounds are visible.
 * The actual glyphs, composing text, selection and caret stay with the native IME.
 */
export function MarkdownBackdrop({
  draft,
  markdown,
  style,
  scrollTop,
  onTextLayout,
}: {
  draft: StoreApi<string>;
  markdown: boolean;
  style: TextProps["style"];
  scrollTop: number;
  onTextLayout?: (event: TextLayoutEvent) => void;
}) {
  const text = useStore(draft);
  const content = useMemo(() => {
    const marks = markdown ? draftMarks(text) : [];
    if (!marks.length) return null;
    const nodes: ReactNode[] = [];
    let cursor = 0;
    for (const { start, end, kind } of marks) {
      if (start > cursor) nodes.push(text.slice(cursor, start));
      nodes.push(
        <Text key={start} style={styles[kind]}>
          {text.slice(start, end)}
        </Text>,
      );
      cursor = end;
    }
    nodes.push(text.slice(cursor));
    return nodes;
  }, [markdown, text]);
  if (!onTextLayout && !content) return null;
  return (
    <View aria-hidden style={styles.clip}>
      <Text
        accessible={false}
        style={[style, styles.mirror, { top: -scrollTop }]}
        onTextLayout={onTextLayout}
      >
        {content ?? text}
        {"\u200b"}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  clip: {
    pointerEvents: "none",
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    overflow: "hidden",
  },
  mirror: {
    position: "absolute",
    left: 0,
    right: 0,
    color: "transparent",
    maxHeight: undefined,
    minHeight: undefined,
    height: undefined,
    flex: 0,
  },
  code: { backgroundColor: theme.colors.surface3 },
  marker: { backgroundColor: theme.colors.linkChip },
  heading: { backgroundColor: theme.colors.linkChip },
  emphasis: { backgroundColor: theme.colors.interactionHighlight },
  link: { backgroundColor: theme.colors.linkChip },
  url: { backgroundColor: theme.colors.linkChip },
}));
