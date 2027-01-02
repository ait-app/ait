import { create } from "zustand";
import type { CheckoutGithubChangeRequest } from "@ait/protocol/messages";
import type { Summary } from "./review-model";

export type LineTarget = { path: string; side: "LEFT" | "RIGHT"; line: number };
type Note = LineTarget & { body: string; start: string };
type Review = {
  queue: NonNullable<CheckoutGithubChangeRequest["comments"]>;
  notes: Record<string, Note>;
  body: string;
  target?: LineTarget;
};
type Drafts = {
  comments: Record<string, string>;
  reviews: Record<string, Record<string, Review>>;
};

// Share across pane unmounts in this app session. Never persist unpublished code on disk.
const useDrafts = create<Drafts>(() => ({ comments: {}, reviews: {} }));
const emptyReview: Review = { queue: [], notes: {}, body: "" };
const emptyVersions: Record<string, Review> = {};
export function draftScope(serverId: string, url: string) {
  return JSON.stringify([serverId, url]);
}

export function useCommentDraft(scope: string, thread: string) {
  const key = JSON.stringify([scope, thread]);
  const body = useDrafts((s) => s.comments[key] ?? "");
  function write(value: string, expected?: string) {
    useDrafts.setState((state) => {
      if (expected !== undefined && state.comments[key] !== expected) return state;
      const comments = { ...state.comments };
      if (value) comments[key] = value;
      else delete comments[key];
      return { comments };
    });
  }
  return { body, write };
}

export function useReviewDraft(
  serverId: string,
  summary: Pick<Summary, "url" | "headSha" | "baseSha">,
) {
  const scope = draftScope(serverId, summary.url);
  const revision = JSON.stringify([summary.headSha, summary.baseSha]);
  const versions = useDrafts((s) => s.reviews[scope] ?? emptyVersions);
  const current = versions[revision] ?? emptyReview;
  function update(change: (value: Review) => Review, key = revision) {
    useDrafts.setState((state) => {
      const next = { ...state.reviews[scope] };
      const value = change(next[key] ?? emptyReview);
      if (value.queue.length || value.body || value.target || Object.keys(value.notes).length)
        next[key] = value;
      else delete next[key];
      const reviews = { ...state.reviews };
      if (Object.keys(next).length) reviews[scope] = next;
      else delete reviews[scope];
      return { reviews };
    });
  }
  const previous = Object.entries(versions).filter(
    ([key, value]) =>
      key !== revision && (value.queue.length || value.body || Object.keys(value.notes).length),
  );
  return {
    scope,
    current,
    previous,
    update,
    discard: (key: string) => update(() => emptyReview, key),
  };
}

function lineKey(target?: LineTarget) {
  return target ? JSON.stringify([target.path, target.side, target.line]) : "";
}
export function useLineDraft(
  serverId: string,
  summary: Pick<Summary, "url" | "headSha" | "baseSha">,
) {
  const { current, update } = useReviewDraft(serverId, summary);
  const { target } = current;
  const key = lineKey(target);
  const note = current.notes[key];
  function write(patch: Partial<Pick<Note, "body" | "start">>) {
    if (!target) return;
    update((value) => {
      const notes = { ...value.notes };
      const edited = { ...(notes[key] ?? { ...target, body: "", start: "" }), ...patch };
      if (edited.body || edited.start) notes[key] = edited;
      else delete notes[key];
      return { ...value, notes };
    });
  }
  function clear() {
    update((value) => {
      if (value.notes[key] !== note) return value;
      const notes = { ...value.notes };
      delete notes[key];
      return { ...value, notes, target: lineKey(value.target) === key ? undefined : value.target };
    });
  }
  return {
    key,
    target,
    body: note?.body ?? "",
    start: note?.start ?? "",
    clear,
    select: (target?: LineTarget) => update((value) => ({ ...value, target })),
    setBody: (body: string) => write({ body }),
    setStart: (start: string) => write({ start }),
  };
}
