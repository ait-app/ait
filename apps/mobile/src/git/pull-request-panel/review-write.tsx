import { useReviewDraft } from "./review-drafts";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { Avatar } from "./review-shared";
import { useQueryClient } from "@tanstack/react-query";
import { Pressable, Modal, View, Text, ScrollView, TextInput } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { GithubComposer } from "./github-composer";
import type { CheckoutGithubChangeRequest } from "@ait/protocol/messages";
import { Settings, SmilePlus } from "lucide-react-native";
import { Button } from "@/components/ui/button";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useToast } from "@/contexts/toast-context";
import type { Summary } from "./review-model";
import type { PrTimelineEntry } from "./timeline";
import { Choice, ui, followLink, useGithubText } from "./review-ui";
export { useGithubText } from "./review-ui";

type Change = Omit<
  CheckoutGithubChangeRequest,
  "cwd" | "type" | "requestId" | "headSha" | "baseSha" | "expectedUrl"
>;
type Inline = NonNullable<Change["comments"]>[number];
type Editor = "description" | "labels" | "assignees" | "reviewers" | "review";
type Edit = { action: Editor; body: string };
type Writer = {
  scope: string;
  busy: boolean;
  send: (change: Change) => Promise<boolean>;
  edit: (action: Editor) => void;
  stage: (comment: Inline) => void;
  count: number;
};
const Context = createContext<Writer | null>(null);
export function useWriter() {
  return useContext(Context);
}
export function GithubDialog({
  title,
  close,
  children,
  footer,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const tr = useGithubText();
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View style={styles.backdrop}>
        <View style={[ui.card, styles.dialog]}>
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
  prNumber,
  serverId,
  cwd,
  summary,
  open,
  refresh,
  children,
}: {
  serverId: string;
  cwd: string;
  summary: Summary;
  prNumber?: number;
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
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [draft, setDraft] = useState<Edit>();
  const [preview, setPreview] = useState(false);
  const [event, setEvent] = useState<NonNullable<Change["event"]>>("COMMENT");
  const { scope, current, previous, update, discard } = useReviewDraft(serverId, summary);
  const { queue } = current;
  const [inspect, setInspect] = useState(false);
  const setQueue = (change: (items: Inline[]) => Inline[]) =>
    update((value) => ({ ...value, queue: change(value.queue) }));
  if (!enabled || !client || !open) return <>{children}</>;
  const send = async (input: Change) => {
    if (lock.current) return false;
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
  const edit = (action: Editor) => {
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
    setPreview(false);
    setEvent("COMMENT");
    setDraft({ action, body: values[action] });
  };
  const list = draft && ["labels", "assignees", "reviewers"].includes(draft.action);
  const review = draft?.action === "review";
  const submit = async () => {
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
        busy,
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
      {draft ? (
        <GithubDialog
          title={labels[draft.action] + " · GitHub"}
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
                disabled={busy || (!!required && !draft.body.trim())}
                onPress={() => void submit()}
              >
                {tr("Publish to GitHub", "发布到 GitHub")}
              </Button>
            </>
          }
        >
          {review ? (
            <View style={ui.wrap}>
              {(["COMMENT", "APPROVE", "REQUEST_CHANGES"] as const).map((value, index) => (
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ checked: event === value }}
                  style={ui.row}
                  key={value}
                  onPress={() => setEvent(value)}
                >
                  <View style={[styles.circle, event === value && styles.checked]} />
                  <Text style={event === value ? ui.strong : ui.text}>
                    {
                      [
                        tr("Comment", "评论"),
                        tr("Approve", "批准"),
                        tr("Request changes", "请求修改"),
                      ][index]
                    }
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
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
            <Text style={ui.muted}>
              {tr(
                "Separate names with commas. Clear to remove all.",
                "用英文逗号分隔名称，留空将全部移除。",
              )}
            </Text>
          ) : (
            <View style={ui.wrap}>
              <Choice
                label={tr("Write", "编辑")}
                active={!preview}
                onPress={() => setPreview(false)}
              />
              <Choice
                label={tr("Preview", "预览")}
                active={preview}
                onPress={() => setPreview(true)}
              />
            </View>
          )}
          {preview ? (
            <MarkdownRenderer compact text={draft.body} onLinkPress={followLink} />
          ) : (
            <TextInput
              testID="pr-write-body"
              style={[ui.input, !list && styles.body]}
              multiline={!list}
              value={draft.body}
              editable={!busy}
              onChangeText={(body) => {
                if (review) update((value) => ({ ...value, body }));
                setDraft({ ...draft, body });
              }}
            />
          )}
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
  const tr = useGithubText();
  return (
    <View style={ui.row}>
      <Text style={[ui.fill, ui.muted, { fontWeight: "600", fontSize: 12 }]}>{title}</Text>
      {writer ? (
        <Button
          size="xs"
          variant="ghost"
          accessibilityLabel={tr("Edit ", "编辑") + title}
          leftIcon={Settings}
          onPress={() => writer.edit(field)}
        />
      ) : null}
    </View>
  );
}

export function SubmitReview() {
  const writer = useWriter();
  const tr = useGithubText();
  return writer ? (
    <Button
      size="xs"
      variant="default"
      onPress={() => writer.edit("review")}
    >
      {tr("Review changes", "评审更改")}
      {writer.count ? " (" + writer.count + ")" : ""} ▾
    </Button>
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
}: {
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
  const writer = useWriter();
  const tr = useGithubText();

  const [preview, setPreview] = useState(false);
  if (!writer) return null;
  const comment = { line, side, path, body: note, startLine: start ? Number(start) : undefined };
  const disabled =
    writer.busy ||
    !note.trim() ||
    (!!start && (!Number.isInteger(Number(start)) || Number(start) < 1 || Number(start) > line));
  return (
    <>
      <View style={ui.wrap}>
        <Text style={ui.muted}>{tr("Start line", "起始行")}</Text>
        <TextInput
          value={start}
          style={[ui.input, styles.line]}
          keyboardType="number-pad"
          placeholder={String(line)}
          onChangeText={setStart}
        />
        {side === "RIGHT" ? (
          <Button
            variant="ghost"
            size="xs"
            onPress={() =>
              update(
                note +
                  "\n\n" +
                  String.fromCharCode(96).repeat(3) +
                  "suggestion\n" +
                  code +
                  "\n" +
                  String.fromCharCode(96).repeat(3),
              )
            }
          >
            {tr("Suggest change", "建议修改")}
          </Button>
        ) : null}
        <Button size="xs" variant="ghost" onPress={() => setPreview(!preview)}>
          {tr("Preview", "预览")}
        </Button>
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
          {tr("Post now", "立即评论")}
        </Button>
        <Button
          size="xs"
          disabled={disabled || writer.count >= 50}
          onPress={() => {
            writer.stage(comment);
            clear();
          }}
        >
          {tr("Add to review", "加入评审")}
        </Button>
      </View>
      {preview ? <MarkdownRenderer compact text={note} onLinkPress={followLink} /> : null}
    </>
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
