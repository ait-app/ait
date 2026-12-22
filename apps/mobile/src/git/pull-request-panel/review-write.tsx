import { ReviewOptions, type OptionField } from "./review-options";
import { useReviewDraft } from "./review-drafts";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { Avatar } from "./review-shared";
import { useQueryClient } from "@tanstack/react-query";
import {
  useWindowDimensions,
  Pressable,
  Modal,
  View,
  Text,
  ScrollView,
  TextInput,
} from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { GithubComposer, MarkdownEditor } from "./github-composer";
import type { CheckoutGithubChangeRequest } from "@ait/protocol/messages";
import { Settings, SmilePlus } from "lucide-react-native";
import { Button } from "@/components/ui/button";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useToast } from "@/contexts/toast-context";
import type { Summary } from "./review-model";
import type { PrTimelineEntry } from "./timeline";
import { ui, followLink, useGithubText } from "./review-ui";
export { useGithubText } from "./review-ui";

type Change = Omit<
  CheckoutGithubChangeRequest,
  "cwd" | "type" | "requestId" | "headSha" | "baseSha" | "expectedUrl"
>;
type Inline = NonNullable<Change["comments"]>[number];
type Editor = "description" | "labels" | "assignees" | "reviewers" | "review";
type Anchor = { right: number; top: number };
type Edit = { head: string; anchor?: Anchor; action: Editor; body: string };
type Writer = {
  scope: string;
  busy: boolean;
  send: (change: Change) => Promise<boolean>;
  edit: (action: Editor, anchor?: Anchor) => void;
  stage: (comment: Inline) => void;
  count: number;
};
const Context = createContext<Writer | null>(null);
export function useWriter() {
  return useContext(Context);
}
export function GithubDialog({
  compact,
  title,
  close,
  children,
  footer,
  anchor,
}: {
  compact?: boolean;
  anchor?: Anchor;
  title: string;
  close: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const tr = useGithubText();
  const { width, height } = useWindowDimensions();
  const { theme } = useUnistyles();
  const floating = anchor && (compact ? width > 375 : width > 740 && anchor.top < height - 295);
  const size = compact ? 332 : 520;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View style={[styles.backdrop, !!floating && { backgroundColor: "transparent" }]}>
        <Pressable style={StyleSheet.absoluteFillObject} onPress={close} />
        <View
          testID={floating ? "pr-review-popover" : undefined}
          style={[
            ui.card,
            styles.dialog,
            floating && {
              position: "absolute",
              top: compact ? Math.max(8, Math.min(anchor.top + 4, height - 430)) : anchor.top + 5,
              right: Math.min(width - size - 16, Math.max(10, width - anchor.right)),
              width: size,
              maxHeight: compact ? Math.min(418, height - 16) : height - anchor.top - 18,
              backgroundColor: theme.colors.surface0,
              boxShadow: "0 8px 26px rgba(0,0,0,.24)",
            },
          ]}
        >
          <View style={ui.bar}>
            <Text style={[ui.strong, ui.fill]}>{title}</Text>
            <Button
              size="xs"
              variant="ghost"
              accessibilityLabel={tr("Close", "关闭")}
              onPress={close}
            >
              ×
            </Button>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.pad}>
            {children}
          </ScrollView>
          {footer ? <View style={ui.bar}>{footer}</View> : null}
        </View>
      </View>
    </Modal>
  );
}

function useLabels() {
  const tr = useGithubText();
  return {
    description: tr("Description", "描述"),
    assignees: tr("Assignees", "负责人"),
    reviewers: tr("Request reviewers", "邀请评审"),
    labels: tr("Labels", "标签"),
    review: tr("Submit review", "提交评审"),
  };
}

export function GithubWriter({
  accountScope,
  stale,
  prNumber,
  serverId,
  cwd,
  summary,
  open,
  refresh,
  children,
}: {
  accountScope?: string;
  serverId: string;
  cwd: string;
  summary: Summary;
  prNumber?: number;
  stale?: boolean;
  open: boolean;
  refresh?: () => void;
  children: ReactNode;
}) {
  const client = useHostRuntimeClient(serverId);
  const enabled = useSessionStore(
    (s) => s.sessions[serverId]?.serverInfo?.features?.checkoutGithubChange,
  );
  const toast = useToast();
  const tr = useGithubText();
  const labels = useLabels();
  const choices = useSessionStore((s) => s.sessions[serverId]?.serverInfo?.features?.githubChoices);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [draft, setDraft] = useState<Edit>();

  const [event, setEvent] = useState<NonNullable<Change["event"]>>("COMMENT");
  const { scope, current, previous, update, discard } = useReviewDraft(serverId, summary);
  const { queue } = current;
  const [inspect, setInspect] = useState(false);
  const setQueue = (change: (items: Inline[]) => Inline[]) =>
    update((value) => ({ ...value, queue: change(value.queue) }));
  if (!enabled || !client || !open) return <>{children}</>;
  const send = async (input: Change) => {
    if (stale || lock.current) return false;
    setBusy(true);
    lock.current = true;
    try {
      const res = await client.checkoutGithubChange({
        ...input,
        cwd,
        prNumber,
        expectedUrl: summary.url,
        headSha: summary.headSha,
        baseSha: summary.baseSha,
      });
      if (res.error) throw new Error(res.error.message);
      refresh?.();
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setBusy(false);
      lock.current = false;
    }
  };
  const edit = (action: Editor, anchor?: Anchor) => {
    const values = {
      description: summary.body ?? "",
      assignees: summary.assignees.join(", "),
      labels: summary.labels.map((l) => l.name).join(", "),
      reviewers: Object.entries(summary.reviewers)
        .filter(([, v]) => v === "PENDING")
        .map(([login]) => login)
        .join(", "),
      review: current.body,
    };

    setEvent("COMMENT");
    setDraft({ head: summary.headSha, action, anchor, body: values[action] });
  };
  const list = draft && ["labels", "assignees", "reviewers"].includes(draft.action);
  const review = draft?.action === "review";
  const submit = async () => {
    if (stale || draft?.head !== summary.headSha) return;
    if (!draft) return;
    const change: Change = list
      ? {
          action: draft.action,
          names: [
            ...new Set(
              draft.body
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
            ),
          ],
        }
      : review
        ? { ...draft, event, comments: queue }
        : draft;
    if (await send(change)) {
      if (review)
        update((value) => ({
          ...value,
          queue: value.queue.filter((item) => !queue.includes(item)),
          body: value.body === draft.body ? "" : value.body,
        }));
      setDraft(undefined);
    }
  };
  const required =
    review && (event === "REQUEST_CHANGES" || (event === "COMMENT" && !queue.length));
  return (
    <Context.Provider
      value={{
        scope,
        busy: busy || !!stale,
        send,
        edit,
        stage: (item) => setQueue((items) => [...items, item]),
        count: queue.length,
      }}
    >
      {previous.length ? (
        <View style={ui.bar}>
          <Text style={[ui.warning, ui.fill]}>
            {tr("Drafts from an earlier revision need review", "版本已变更，旧草稿需重新核对")}
          </Text>
          <Button size="xs" variant="outline" onPress={() => setInspect(true)}>
            {tr("View drafts", "查看旧稿")}
          </Button>
        </View>
      ) : null}
      {inspect ? (
        <GithubDialog
          title={tr(
            "Previous drafts · copy after verifying the lines",
            "旧版草稿 · 核对行号后复制使用",
          )}
          close={() => setInspect(false)}
        >
          {previous.map(([key, value]) => {
            const [head, base] = JSON.parse(key) as string[];
            return (
              <View key={key} style={[ui.card, ui.pad]}>
                <Text style={ui.mono}>
                  {base?.slice(0, 8)} ← {head?.slice(0, 8)}
                </Text>
                {value.body ? (
                  <Text selectable style={ui.text}>
                    {value.body}
                  </Text>
                ) : null}
                {[...value.queue, ...Object.values(value.notes)].map((item, index) => {
                  const first = "start" in item ? item.start : item.startLine;
                  return (
                    <Text selectable key={index} style={ui.text}>
                      {item.path} · {item.side} {first ? first + "–" : ""}
                      {item.line}
                      {"\n"}
                      {item.body}
                    </Text>
                  );
                })}
                <Button
                  size="xs"
                  variant="outline"
                  onPress={() => {
                    discard(key);
                    if (previous.length === 1) setInspect(false);
                  }}
                >
                  {tr("Discard this revision’s drafts", "丢弃此版本草稿")}
                </Button>
              </View>
            );
          })}
        </GithubDialog>
      ) : null}
      {children}
      {draft && list && choices ? (
        <GithubDialog
          compact
          title={labels[draft.action]}
          anchor={draft.anchor}
          close={() => {
            if (!busy) setDraft(undefined);
          }}
        >
          <ReviewOptions
            source={{ serverId, cwd, scope: accountScope }}
            field={draft.action as OptionField}
            summary={summary}
            disabled={busy || !!stale || draft.head !== summary.headSha}
            save={async (names) => {
              if (await send({ action: draft.action, names })) setDraft(undefined);
            }}
          />
        </GithubDialog>
      ) : draft ? (
        <GithubDialog
          anchor={draft.anchor}
          title={review ? tr("Finish your review", "完成评审") : labels[draft.action] + " · GitHub"}
          close={() => {
            if (!busy) setDraft(undefined);
          }}
          footer={
            <>
              <View style={ui.fill} />
              <Button
                size="sm"
                testID="pr-write-submit"
                loading={busy}
                disabled={
                  draft.head !== summary.headSha ||
                  stale ||
                  busy ||
                  (!!required && !draft.body.trim())
                }
                onPress={() => void submit()}
              >
                {review ? labels.review : tr("Publish to GitHub", "发布到 GitHub")}
              </Button>
            </>
          }
        >
          {review
            ? queue.map((item, i) => (
                <View key={i} style={[ui.card, ui.pad]}>
                  <View style={ui.row}>
                    <Text style={[ui.mono, ui.fill]}>
                      {item.path} · {item.side} {item.startLine ? item.startLine + "–" : ""}
                      {item.line}
                    </Text>
                    <Button
                      size="xs"
                      variant="ghost"
                      onPress={() => setQueue((items) => items.filter((_, index) => i !== index))}
                    >
                      {tr("Remove", "移除")}
                    </Button>
                  </View>
                  <MarkdownRenderer compact text={item.body} onLinkPress={followLink} />
                </View>
              ))
            : null}
          {list ? (
            <>
              <Text style={ui.muted}>
                {tr(
                  "Separate names with commas. Clear to remove all.",
                  "用英文逗号分隔名称，留空将全部移除。",
                )}
              </Text>
              <TextInput
                testID="pr-write-body"
                style={ui.input}
                value={draft.body}
                editable={!busy}
                onChangeText={(body) => setDraft({ ...draft, body })}
              />
            </>
          ) : (
            <MarkdownEditor
              id="pr-write"
              inputId="pr-write-body"
              draft={draft.body}
              busy={busy}
              setDraft={(body) => {
                if (review) update((value) => ({ ...value, body }));
                setDraft({ ...draft, body });
              }}
            />
          )}
          {review ? (
            <View style={ui.column}>
              {(["COMMENT", "APPROVE", "REQUEST_CHANGES"] as const).map((value, index) => (
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ checked: event === value }}
                  style={ui.row}
                  key={value}
                  onPress={() => setEvent(value)}
                >
                  <View style={[styles.circle, event === value && styles.checked]} />
                  <View style={ui.fill}>
                    <Text style={event === value ? ui.strong : ui.text}>
                      {
                        [
                          tr("Comment", "评论"),
                          tr("Approve", "批准"),
                          tr("Request changes", "请求修改"),
                        ][index]
                      }
                    </Text>
                    <Text style={ui.muted}>
                      {
                        [
                          tr(
                            "Submit feedback without approving or requesting changes.",
                            "仅提交反馈，不批准或请求修改。",
                          ),
                          tr("Approve merging these changes.", "同意合并这些更改。"),
                          tr("Ask for revisions before merging.", "请作者修改后再合并。"),
                        ][index]
                      }
                    </Text>
                  </View>
                </Pressable>
              ))}
            </View>
          ) : null}
        </GithubDialog>
      ) : null}
    </Context.Provider>
  );
}

export function ReviewActions({ serverId }: { serverId: string }) {
  const writer = useWriter();
  const account = useQueryClient().getQueryData<{ login: string }>(["github-account", serverId]);
  if (!writer) return null;
  return (
    <View style={{ flexDirection: "row", gap: 13 }}>
      <Avatar size={38} login={account?.login} />
      <View style={ui.fill}>
        <GithubComposer
          scope={writer.scope}
          id="pr-write-comment"
          disabled={writer.busy}
          submit={(body) => writer.send({ action: "comment", body })}
        />
      </View>
    </View>
  );
}

export function ReviewField({
  field,
  title,
}: {
  field: "assignees" | "labels" | "reviewers";
  title: string;
}) {
  const writer = useWriter();
  const ref = useRef<View>(null);
  const tr = useGithubText();
  return (
    <View style={ui.row}>
      <Text style={[ui.fill, ui.muted, { fontWeight: "600", fontSize: 12 }]}>{title}</Text>
      {writer ? (
        <View ref={ref} collapsable={false}>
          <Button
            testID={"gh-edit-" + field}
            size="xs"
            variant="ghost"
            accessibilityLabel={tr("Edit ", "编辑") + title}
            leftIcon={Settings}
            onPress={() => {
              if (!ref.current?.measureInWindow) return writer.edit(field);
              ref.current.measureInWindow((x, y, w, h) =>
                writer.edit(field, { right: x + w, top: y + h }),
              );
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

export function SubmitReview() {
  const writer = useWriter();
  const tr = useGithubText();
  const ref = useRef<View>(null);
  return writer ? (
    <View ref={ref} collapsable={false}>
      <Button
        testID="pr-review-changes"
        disabled={writer.busy}
        size="xs"
        variant="default"
        onPress={() => {
          if (!ref.current?.measureInWindow) return writer.edit("review");
          ref.current.measureInWindow((x, y, w, h) =>
            writer.edit("review", { right: x + w, top: y + h }),
          );
        }}
      >
        {tr("Review changes", "评审更改")}
        {writer.count ? " (" + writer.count + ")" : ""} ▾
      </Button>
    </View>
  ) : null;
}
export function ThreadActions({
  entry,
  children,
}: {
  entry: PrTimelineEntry;
  children?: ReactNode;
}) {
  const writer = useWriter();
  const tr = useGithubText();
  const [react, setReact] = useState(false);
  const [reply, setReply] = useState(false);
  if (!writer || entry.kind === "review")
    return children ? <View style={[styles.thread, ui.wrap]}>{children}</View> : null;
  const comments = entry.kind === "thread" ? entry.comments : [entry.activity];
  const thread =
    entry.kind === "thread" ? (entry.location?.threadId ?? entry.comments[0]?.threadId) : null;
  return (
    <View style={styles.thread}>
      {thread && !reply ? (
        <Pressable
          accessibilityRole="button"
          testID={"pr-reply-" + thread}
          style={styles.placeholder}
          onPress={() => setReply(true)}
        >
          <Text style={ui.muted}>{tr("Reply…", "回复…")}</Text>
        </Pressable>
      ) : null}
      {reply && thread ? (
        <GithubComposer
          scope={writer.scope}
          id={"pr-reply-" + thread}
          onCancel={() => setReply(false)}
          disabled={writer.busy}
          submit={async (body) => {
            const ok = await writer.send({ action: "reply", target: thread, body });
            if (ok) setReply(false);
            return ok;
          }}
        />
      ) : null}
      <View style={ui.wrap}>
        {thread && entry.kind === "thread" ? (
          <Button
            variant="outline"
            size="xs"
            disabled={writer.busy}
            onPress={() =>
              void writer.send({
                action: entry.isResolved ? "unresolve" : "resolve",
                target: thread,
              })
            }
          >
            {entry.isResolved ? tr("Reopen", "重新打开") : tr("Resolve conversation", "解决对话")}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="xs"
          leftIcon={SmilePlus}
          accessibilityLabel={tr("Add reaction", "添加表情")}
          onPress={() => setReact(!react)}
        />
        {children}
      </View>
      {react
        ? comments
            .filter((c) => c.kind === "comment")
            .map((comment) => (
              <View key={comment.id} style={ui.wrap}>
                <Text style={ui.muted}>{comment.author}</Text>
                {["THUMBS_UP", "THUMBS_DOWN", "HEART", "HOORAY", "ROCKET", "EYES"].map(
                  (reaction, i) => (
                    <Button
                      key={reaction}
                      variant="ghost"
                      size="xs"
                      disabled={writer.busy}
                      onPress={() =>
                        void writer
                          .send({ action: "react", target: comment.id, reaction })
                          .then((ok) => {
                            if (ok) setReact(false);
                          })
                      }
                    >
                      {["👍", "👎", "❤️", "🎉", "🚀", "👀"][i]}
                    </Button>
                  ),
                )}
              </View>
            ))
        : null}
    </View>
  );
}

export function InlineActions({
  line,
  side,
  path,
  note,
  start,
  setStart,
  code,
  update,
  clear,
  cancel,
  delegate,
  writable,
}: {
  writable: boolean;
  cancel: () => void;
  delegate: () => void;
  line: number;
  side: "LEFT" | "RIGHT";
  path: string;
  note: string;
  start: string;
  setStart: (value: string) => void;
  code: string;
  update: (value: string) => void;
  clear: () => void;
}) {
  const context = useWriter();
  const writer = writable ? context : null;
  const tr = useGithubText();

  const [extra, more] = useState(false);
  const comment = { line, side, path, body: note, startLine: start ? Number(start) : undefined };
  const disabled =
    writer?.busy ||
    !note.trim() ||
    (!!start && (!Number.isInteger(Number(start)) || Number(start) < 1 || Number(start) > line));
  return (
    <MarkdownEditor
      id="pr-inline"
      inputId="pr-line-draft"
      draft={note}
      setDraft={update}
      busy={writer?.busy}
      tools={
        side === "RIGHT" && writer ? (
          <Button
            size="xs"
            variant="ghost"
            onPress={() => {
              const fence = String.fromCharCode(96).repeat(3);
              update([note, fence + "suggestion", code, fence].filter((s, i) => i || s).join("\n"));
            }}
          >
            {tr("Suggest change", "建议修改")}
          </Button>
        ) : null
      }
    >
      <View style={[ui.wrap, { padding: 8 }]}>
        {writer ? (
          <Button
            size="xs"
            variant="ghost"
            accessibilityLabel={tr("More options", "更多选项")}
            onPress={() => more(!extra)}
          >
            ⋯
          </Button>
        ) : null}
        {extra || !writer ? (
          <>
            {writer ? (
              <>
                <Text style={ui.muted}>{tr("Start line", "起始行")}</Text>
                <TextInput
                  value={start}
                  style={[ui.input, styles.line]}
                  keyboardType="number-pad"
                  placeholder={String(line)}
                  onChangeText={setStart}
                />
              </>
            ) : null}
            <Button size="xs" variant="ghost" disabled={!note.trim()} onPress={delegate}>
              {tr("Send to Agent", "交给 Agent")}
            </Button>
          </>
        ) : null}
        <View style={ui.fill} />
        <Button size="xs" variant="ghost" disabled={writer?.busy} onPress={cancel}>
          {tr("Cancel", "取消")}
        </Button>
        {writer ? (
          <>
            <Button
              variant="outline"
              size="xs"
              disabled={disabled}
              onPress={() =>
                void writer.send({ action: "inline", comments: [comment] }).then((ok) => {
                  if (ok) clear();
                })
              }
            >
              {tr("Add single comment", "添加单条评论")}
            </Button>
            <Button
              size="xs"
              disabled={disabled || writer.count >= 50}
              onPress={() => {
                writer.stage(comment);
                clear();
              }}
            >
              {writer.count
                ? tr("Add review comment", "添加评审评论")
                : tr("Start a review", "开始评审")}
            </Button>
          </>
        ) : null}
      </View>
    </MarkdownEditor>
  );
}
const styles = StyleSheet.create((theme) => ({
  circle: {
    height: 15,
    width: 15,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.foregroundMuted,
  },
  checked: { borderWidth: 5, borderColor: theme.colors.link },
  placeholder: {
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    borderRadius: 6,
    padding: 9,
    backgroundColor: theme.colors.surface0,
  },
  thread: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    gap: 6,
    borderTopWidth: 1,
    borderColor: theme.colors.border,
  },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  dialog: { maxHeight: "92%", width: "100%", maxWidth: 760 },
  body: { minHeight: 110, textAlignVertical: "top" },
  line: { width: 64 },
}));
