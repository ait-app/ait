import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
  checkoutCommitFileDiffQueryKey,
  checkoutDiffQueryKey,
  checkoutCommitsQueryKey,
  checkoutPrStatusQueryKey,
  checkoutStatusQueryKey,
  invalidateCheckoutGitQueriesForClient,
  invalidateCheckoutGitQueriesForServer,
} from "@/git/query-keys";
import {
  prPanePipelineQueryKey,
  prPaneTimelineQueryKey,
} from "@/git/pull-request-panel/query-keys";

describe("checkout query keys", () => {
  const serverId = "server-1";
  const cwd = "/tmp/repo";

  it("invalidates every query for a checkout without touching other checkouts", async () => {
    const queryClient = new QueryClient();

    queryClient.setQueryData(checkoutStatusQueryKey(serverId, cwd), { isGit: true });
    queryClient.setQueryData(checkoutDiffQueryKey(serverId, cwd, "base", "main", true), {
      files: [],
    });
    queryClient.setQueryData(checkoutPrStatusQueryKey(serverId, cwd), { status: { number: 12 } });
    queryClient.setQueryData(checkoutCommitsQueryKey(serverId, cwd), { commits: [] });
    queryClient.setQueryData(checkoutCommitsQueryKey(serverId, "/tmp/other"), { commits: [] });
    queryClient.setQueryData(prPaneTimelineQueryKey({ serverId, cwd, prNumber: 12 }), {
      items: [],
    });
    queryClient.setQueryData(prPaneTimelineQueryKey({ serverId, cwd, prNumber: 13 }), {
      items: [],
    });
    queryClient.setQueryData(
      prPanePipelineQueryKey({ serverId, cwd, pipelineId: 9001, changeRequestNumber: 1 }),
      {
        stages: [],
      },
    );
    queryClient.setQueryData(
      prPaneTimelineQueryKey({ serverId, cwd: "/tmp/other", prNumber: 12 }),
      { items: [] },
    );
    queryClient.setQueryData(
      prPanePipelineQueryKey({
        serverId,
        cwd: "/tmp/other",
        pipelineId: 9001,
        changeRequestNumber: 1,
      }),
      { stages: [] },
    );

    await invalidateCheckoutGitQueriesForClient(queryClient, { serverId, cwd });

    expect(queryClient.getQueryState(checkoutStatusQueryKey(serverId, cwd))?.isInvalidated).toBe(
      true,
    );
    expect(
      queryClient.getQueryState(checkoutDiffQueryKey(serverId, cwd, "base", "main", true))
        ?.isInvalidated,
    ).toBe(true);
    expect(queryClient.getQueryState(checkoutPrStatusQueryKey(serverId, cwd))?.isInvalidated).toBe(
      true,
    );
    expect(queryClient.getQueryState(checkoutCommitsQueryKey(serverId, cwd))?.isInvalidated).toBe(
      true,
    );
    expect(
      queryClient.getQueryState(checkoutCommitsQueryKey(serverId, "/tmp/other"))?.isInvalidated,
    ).toBe(false);
    expect(
      queryClient.getQueryState(prPaneTimelineQueryKey({ serverId, cwd, prNumber: 12 }))
        ?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(prPaneTimelineQueryKey({ serverId, cwd, prNumber: 13 }))
        ?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(
        prPanePipelineQueryKey({ serverId, cwd, pipelineId: 9001, changeRequestNumber: 1 }),
      )?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(
        prPaneTimelineQueryKey({ serverId, cwd: "/tmp/other", prNumber: 12 }),
      )?.isInvalidated,
    ).toBe(false);
    expect(
      queryClient.getQueryState(
        prPanePipelineQueryKey({
          serverId,
          cwd: "/tmp/other",
          pipelineId: 9001,
          changeRequestNumber: 1,
        }),
      )?.isInvalidated,
    ).toBe(false);

    queryClient.clear();
  });

  it("gives a checkout one key however its directory is spelled", () => {
    for (const spelled of ["/tmp/repo/", "/tmp/repo//", " /tmp/repo ", "\\tmp\\repo\\"]) {
      expect(checkoutStatusQueryKey(serverId, spelled)).toEqual(
        checkoutStatusQueryKey(serverId, cwd),
      );
      expect(checkoutPrStatusQueryKey(serverId, spelled)).toEqual(
        checkoutPrStatusQueryKey(serverId, cwd),
      );
      expect(checkoutCommitsQueryKey(serverId, spelled)).toEqual(
        checkoutCommitsQueryKey(serverId, cwd),
      );
      expect(checkoutCommitFileDiffQueryKey(serverId, spelled, "abc", "a.ts")).toEqual(
        checkoutCommitFileDiffQueryKey(serverId, cwd, "abc", "a.ts"),
      );
      expect(prPaneTimelineQueryKey({ serverId, cwd: spelled, prNumber: 12 })).toEqual(
        prPaneTimelineQueryKey({ serverId, cwd, prNumber: 12 }),
      );
      expect(
        prPanePipelineQueryKey({
          serverId,
          cwd: spelled,
          pipelineId: 9001,
          changeRequestNumber: 1,
        }),
      ).toEqual(
        prPanePipelineQueryKey({ serverId, cwd, pipelineId: 9001, changeRequestNumber: 1 }),
      );
    }
    expect(checkoutStatusQueryKey(serverId, "C:\\repo\\")).toEqual(
      checkoutStatusQueryKey(serverId, "C:/repo"),
    );
    // A bare root and a missing directory stay what they are.
    expect(checkoutStatusQueryKey(serverId, "/")).toEqual(["checkoutStatus", serverId, "/"]);
    expect(checkoutStatusQueryKey(serverId, "")).toEqual(["checkoutStatus", serverId, ""]);
    expect(checkoutStatusQueryKey(serverId, "/tmp/other")).not.toEqual(
      checkoutStatusQueryKey(serverId, cwd),
    );
  });

  it("invalidates a checkout's queries when its directory is spelled another way", async () => {
    const queryClient = new QueryClient();
    const recorded = `${cwd}/`;
    const statusKey = checkoutStatusQueryKey(serverId, cwd);
    const prStatusKey = checkoutPrStatusQueryKey(serverId, cwd);
    const commitsKey = checkoutCommitsQueryKey(serverId, cwd);
    const timelineKey = prPaneTimelineQueryKey({ serverId, cwd, prNumber: 12 });
    // The diff key keeps the spelling its subscription was opened with.
    const diffKey = checkoutDiffQueryKey(serverId, cwd, "base", "main", true);
    const recordedDiffKey = checkoutDiffQueryKey(serverId, recorded, "base", "main", true);
    const otherKey = checkoutStatusQueryKey(serverId, "/tmp/repository");
    const keys = [statusKey, prStatusKey, commitsKey, timelineKey, diffKey, recordedDiffKey];
    for (const key of [...keys, otherKey]) queryClient.setQueryData(key, {});

    await invalidateCheckoutGitQueriesForClient(queryClient, { serverId, cwd: recorded });

    for (const key of keys) {
      expect(queryClient.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
    }
    expect(queryClient.getQueryState(otherKey)?.isInvalidated).toBe(false);
  });

  it("invalidates fetch-based checkout queries server-wide without touching other servers", async () => {
    const queryClient = new QueryClient();
    const otherServerId = "server-2";
    const otherCwd = "/tmp/repo-2";

    queryClient.setQueryData(checkoutStatusQueryKey(serverId, cwd), { isGit: true });
    queryClient.setQueryData(checkoutStatusQueryKey(serverId, otherCwd), { isGit: true });
    queryClient.setQueryData(checkoutPrStatusQueryKey(serverId, cwd), { status: { number: 12 } });
    queryClient.setQueryData(checkoutCommitsQueryKey(serverId, cwd), { commits: [] });
    queryClient.setQueryData(checkoutCommitsQueryKey(otherServerId, cwd), { commits: [] });
    queryClient.setQueryData(prPaneTimelineQueryKey({ serverId, cwd, prNumber: 12 }), {
      items: [],
    });
    queryClient.setQueryData(
      prPanePipelineQueryKey({ serverId, cwd, pipelineId: 9001, changeRequestNumber: 1 }),
      {
        stages: [],
      },
    );
    // Subscription-fed diff queries are deliberately not part of the server-wide sweep.
    queryClient.setQueryData(checkoutDiffQueryKey(serverId, cwd, "base", "main", true), {
      files: [],
    });
    queryClient.setQueryData(checkoutStatusQueryKey(otherServerId, cwd), { isGit: true });

    await invalidateCheckoutGitQueriesForServer(queryClient, serverId);

    expect(queryClient.getQueryState(checkoutStatusQueryKey(serverId, cwd))?.isInvalidated).toBe(
      true,
    );
    expect(
      queryClient.getQueryState(checkoutStatusQueryKey(serverId, otherCwd))?.isInvalidated,
    ).toBe(true);
    expect(queryClient.getQueryState(checkoutPrStatusQueryKey(serverId, cwd))?.isInvalidated).toBe(
      true,
    );
    expect(queryClient.getQueryState(checkoutCommitsQueryKey(serverId, cwd))?.isInvalidated).toBe(
      true,
    );
    expect(
      queryClient.getQueryState(checkoutCommitsQueryKey(otherServerId, cwd))?.isInvalidated,
    ).toBe(false);
    expect(
      queryClient.getQueryState(prPaneTimelineQueryKey({ serverId, cwd, prNumber: 12 }))
        ?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(
        prPanePipelineQueryKey({ serverId, cwd, pipelineId: 9001, changeRequestNumber: 1 }),
      )?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(checkoutDiffQueryKey(serverId, cwd, "base", "main", true))
        ?.isInvalidated,
    ).toBe(false);
    expect(
      queryClient.getQueryState(checkoutStatusQueryKey(otherServerId, cwd))?.isInvalidated,
    ).toBe(false);

    queryClient.clear();
  });
});
