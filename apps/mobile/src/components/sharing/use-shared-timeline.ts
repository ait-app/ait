import { useSharePoll } from "./use-share-poll";
import { useEffect, useState } from "react";
import type {
  DaemonClient,
  FetchAgentTimelinePayload as Page,
} from "@ait/client/internal/daemon-client";

// Refresh the tail, including the last projected message which can still be growing.
// Preserve pages loaded with "older" only when there is a continuous history.
function mergeTail(previous: Page | null, next: Page): Page {
  const start = next.entries[0]?.seqStart;
  if (
    !previous ||
    next.reset ||
    !next.hasOlder ||
    next.epoch !== previous.epoch ||
    start === undefined ||
    !previous.entries.some((row) => row.seqStart === start)
  )
    return next;
  const prefix = previous.entries.filter((row) => row.seqStart < start);
  return {
    ...next,
    entries: [...prefix, ...next.entries],
    startCursor: previous.startCursor,
    hasOlder: previous.hasOlder,
  };
}

export function useSharedTimeline(client: DaemonClient | null | undefined, agentId: string) {
  const [page, setPage] = useState<Page | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    setPage(null);
    setPending(false);
  }, [client, agentId]);
  const reload = useSharePoll(
    client,
    agentId,
    (connection) => connection.fetchAgentTimeline(agentId, { limit: 100 }),
    (result) => {
      setPage((previous) => mergeTail(previous, result));
      setFailed(false);
      setPending(false);
      return result.agentRunning === true;
    },
    () => {
      setFailed(true);
      setPending(false);
    },
  );
  async function older() {
    if (!client || !page?.startCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const result = await client.fetchAgentTimeline(agentId, {
        direction: "before",
        cursor: page.startCursor,
        limit: 100,
      });
      setPage((current) =>
        current &&
        current.epoch === result.epoch &&
        !result.reset &&
        current.startCursor?.seq === page.startCursor?.seq
          ? {
              ...current,
              startCursor: result.startCursor,
              hasOlder: result.hasOlder,
              entries: [...result.entries, ...current.entries],
            }
          : current,
      );
    } catch {
      setFailed(true);
    } finally {
      setLoadingOlder(false);
    }
  }
  function afterSend() {
    setPending(true);
    reload();
  }
  return { page, failed, older, loadingOlder, afterSend, pending };
}
