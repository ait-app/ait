// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { draftScope, useCommentDraft, useReviewDraft, useLineDraft } from "./review-drafts";

const summary = { url: "https://github.com/org/repo/pull/1", headSha: "head", baseSha: "base" };

it("isolates replies by host, repository and discussion and does not clear a newer edit", () => {
  const initialProps = { server: "a", url: summary.url, id: "thread1" };
  const { result, rerender, unmount } = renderHook(
    ({ server, url, id }) => useCommentDraft(draftScope(server, url), id),
    { initialProps },
  );
  act(() => result.current.write("first"));
  const submitted = result.current;
  act(() => result.current.write("second"));
  for (const scope of [
    { server: "b" },
    { url: summary.url.replace("repo", "fork") },
    { id: "thread2" },
  ]) {
    rerender({ ...initialProps, ...scope });
    expect(result.current.body).toBe("");
  }
  act(() => submitted.write("", "first"));
  rerender(initialProps);
  expect(result.current.body).toBe("second");
  unmount();
});

it("keeps line ranges and queues bound to both commits and guards a late post", () => {
  const { result, rerender, unmount } = renderHook(
    (revision) => ({ line: useLineDraft("a", revision), review: useReviewDraft("a", revision) }),
    { initialProps: summary },
  );
  const target = { path: "src/file.ts", line: 3, side: "RIGHT" as const };
  act(() => result.current.line.select(target));
  act(() => {
    result.current.line.setBody("three");
    result.current.line.setStart("2");
  });
  const sent = result.current.line;
  act(() => result.current.line.select({ ...target, line: 4 }));
  expect(result.current.line.body).toBe("");
  expect(result.current.line.start).toBe("");
  act(() => result.current.line.setBody("four"));
  act(() => sent.clear());
  expect(result.current.line.body).toBe("four");
  act(() =>
    result.current.review.update((v) => ({
      ...v,
      queue: [{ ...target, body: "queued" }],
      body: "review",
    })),
  );
  for (const revision of [{ headSha: "next" }, { baseSha: "new-base" }]) {
    rerender({ ...summary, ...revision });
    expect(result.current.review.current.queue).toEqual([]);
    expect(result.current.review.previous).toHaveLength(1);
    expect(result.current.line.body).toBe("");
    expect(result.current.review.current.body).toBe("");
  }
  rerender(summary);
  expect(result.current.review.current.queue[0]?.body).toBe("queued");
  expect(result.current.line.body).toBe("four");
  unmount();
});
