import { useRef, useState, type ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Bold, Italic, Code, Link2, List, TextQuote } from "lucide-react-native";
import { GithubMarkdown } from "./review-markdown";

import { Button } from "@/components/ui/button";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { ui, useGithubText } from "./review-ui";

import { useCommentDraft } from "./review-drafts";
interface ComposerProps {
  scope: string;
  id: string;
  disabled?: boolean;
  onCancel?: () => void;
  submit: (body: string) => Promise<boolean>;
}

export function GithubComposer({ scope, id, disabled, onCancel, submit }: ComposerProps) {
  const tr = useGithubText();

  const { body: draft, write: setDraft } = useCommentDraft(scope, id);
  const [revision, reset] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const lock = useRef(false);
  const busy = pending || disabled;
  const send = async () => {
    if (lock.current || busy || !draft.trim()) return;
    lock.current = true;
    setPending(true);
    setError(undefined);
    try {
      if (await submit(draft)) {
        setDraft("", draft);
        reset((v) => v + 1);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
      lock.current = false;
    }
  };

  return (
    <MarkdownEditor
      key={revision}
      id={id}
      draft={draft}
      setDraft={setDraft}
      busy={busy}
      reply={!!onCancel}
    >
      <View style={styles.footer}>
        {!error ? <Text style={styles.markdown}>M↓</Text> : null}
        <Text style={[ui.fill, error ? ui.danger : styles.hint]}>
          {error ?? tr("Markdown supported", "支持 Markdown")}
        </Text>
        {onCancel ? (
          <Button variant="ghost" size="xs" onPress={onCancel} disabled={busy}>
            {tr("Cancel", "取消")}
          </Button>
        ) : null}
        <Button
          testID={id + "-send"}
          size="xs"
          variant="default"
          loading={pending}
          disabled={busy || !draft.trim()}
          onPress={send}
        >
          {onCancel ? tr("Reply", "回复") : tr("Comment", "评论")}
        </Button>
      </View>
    </MarkdownEditor>
  );
}
export function MarkdownEditor({
  id,
  draft,
  setDraft,
  busy,
  reply,
  tools,
  children,
  inputId,
}: {
  id: string;
  draft: string;
  setDraft: (text: string) => void;
  busy?: boolean;
  reply?: boolean;
  tools?: ReactNode;
  children?: ReactNode;
  inputId?: string;
}) {
  const tr = useGithubText();
  const { theme } = useUnistyles();
  const [preview, setPreview] = useState(false);
  const [focused, setFocused] = useState(false);
  const input = useRef<TextInput>(null);
  const range = useRef({ start: 0, end: 0 });
  const [selection, setSelection] = useState<{ start: number; end: number }>();

  const formats = [
    [Bold, tr("Bold", "粗体"), "**", "**"],
    [Italic, tr("Italic", "斜体"), "_", "_"],
    [Code, tr("Inline code", "行内代码"), "`", "`"],
    [Link2, tr("Link", "链接"), "[", "](https://)"],
    [TextQuote, tr("Quote", "引用"), "> ", ""],
    [List, tr("List", "列表"), "- ", ""],
  ] as const;

  const format = (before: string, after: string) => {
    const { start, end } = range.current;
    const prefix = draft.slice(0, start);
    const selected = draft.slice(start, end);
    const mark = (!after && prefix && !prefix.endsWith("\n") ? "\n" : "") + before;
    const value = after ? selected : selected.replaceAll("\n", "\n" + before);
    setDraft(prefix + mark + value + after + draft.slice(end));
    const next = start + mark.length;
    range.current = { start: next, end: next + value.length };
    setSelection(range.current);
    input.current?.focus();
  };
  return (
    <View style={[styles.box, focused && styles.focused]} testID={id}>
      <View style={styles.toolbar}>
        <View style={[styles.tabs, styles.folders]}>
          {[tr("Write", "撰写"), tr("Preview", "预览")].map((label, i) => {
            const active = preview === (i === 1);
            return (
              <Pressable
                key={label}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                testID={id + (i === 0 ? "-write" : "-preview")}
                style={[
                  styles.tab,

                  styles.folder,
                  active && styles.selected,
                ]}
                onPress={() => setPreview(i === 1)}
              >
                <Text style={active ? ui.strong : ui.muted}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
        {!preview ? (
          <View style={styles.tools}>
            {tools}
            {formats.map(([Icon, label, before, after]) => (
              <ToolbarButton
                key={label}
                label={label}
                compact
                tooltipSide="top"
                disabled={busy}
                onPress={() => format(before, after)}
              >
                <Icon size={14} color={theme.colors.foregroundMuted} />
              </ToolbarButton>
            ))}
          </View>
        ) : null}
      </View>
      {preview ? (
        <View style={styles.area}>
          {draft.trim() ? (
            <GithubMarkdown text={draft} />
          ) : (
            <Text style={ui.muted}>{tr("Nothing to preview", "暂无预览内容")}</Text>
          )}
        </View>
      ) : (
        <TextInput
          ref={input}
          multiline
          autoFocus={reply}
          testID={inputId ?? id + "-input"}
          value={draft}
          accessibilityLabel={reply ? tr("Reply", "回复") : tr("Add a comment", "添加评论")}
          onSelectionChange={(event) => {
            range.current = event.nativeEvent.selection;
          }}
          selection={selection}
          onChangeText={(value) => {
            setSelection(undefined);
            setDraft(value);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          editable={!busy}
          style={[styles.area, styles.input]}
          placeholderTextColor={theme.colors.foregroundMuted}
          placeholder={
            reply ? tr("Write a reply…", "回复这条讨论…") : tr("Leave a comment…", "添加评论…")
          }
        />
      )}
      {children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  box: {
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface0,
    overflow: "hidden",
  },
  focused: { borderColor: theme.colors.link },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    paddingLeft: 12,
    paddingRight: 6,
  },
  folders: { gap: 3, paddingTop: 6, marginBottom: -1, zIndex: 1 },
  folder: {
    paddingHorizontal: 12,
    height: 33,
    borderTopLeftRadius: 6,
    borderTopRightRadius: 6,
    borderWidth: 1,
    borderColor: "transparent",
    borderBottomWidth: 1,
    borderBottomColor: "transparent",
  },
  selected: {
    backgroundColor: theme.colors.surface0,
    borderColor: theme.colors.border,
    borderBottomColor: theme.colors.surface0,
  },
  markdown: {
    color: theme.colors.foregroundMuted,
    borderColor: theme.colors.foregroundMuted,
    borderWidth: 1,
    borderRadius: 3,
    paddingHorizontal: 3,
    fontSize: 10,
    fontWeight: "700",
  },
  tabs: { flexDirection: "row", gap: 14 },
  tab: {
    height: 36,
    paddingHorizontal: 3,
    justifyContent: "center",
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
  },
  active: { borderBottomColor: theme.colors.link },
  tools: { flexWrap: "wrap", flexDirection: "row", alignItems: "center", minHeight: 32 },
  area: { paddingHorizontal: 14, paddingVertical: 12, minHeight: 88 },
  input: {
    maxHeight: 340,
    textAlignVertical: "top",
    color: theme.colors.foreground,
    fontSize: 14,
    lineHeight: 21,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 14,
    paddingHorizontal: 10,
    paddingBottom: 10,
    paddingTop: 4,
  },
  hint: { fontSize: 12, color: theme.colors.foregroundMuted },
}));
