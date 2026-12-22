import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { githubKey, type Source, type detailRead } from "./github-queries";
import type { GithubKind, GithubItem } from "./github";

export function useGithubVisible() {
  const [visible, setVisible] = useState(() =>
    typeof document !== "undefined" ? !document.hidden : AppState?.currentState !== "background",
  );
  useEffect(() => {
    if (typeof document !== "undefined") {
      const show = () => setVisible(!document.hidden);
      document.addEventListener("visibilitychange", show);
      return () => document.removeEventListener("visibilitychange", show);
    }
    const state = AppState?.addEventListener?.("change", (next) => setVisible(next === "active"));
    return () => state?.remove();
  }, []);
  return visible;
}

type Client = Parameters<typeof detailRead>[0];
type Target = { url: string; cwd: string; number: number };
export function subscribePull(client: Client, target: Target, refresh: (mask: number) => void) {
  const watcher = Date.now().toString(36) + Math.random().toString(36).slice(2);
  const stop = client.on("checkout.github.changed", ({ payload }) => {
    if (payload.url === target.url) refresh(payload.changes);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = true;
  const delays = [2000, 4000, 8000, 12000, 180000];
  let failures = 0;
  async function renew() {
    let watching = false;
    try {
      const result = await client.checkoutGithubBrowse({
        ...target,
        action: "watch",
        watcher,
        kind: "pr",
      });
      const lease = result.data as { watching?: boolean; unsupported?: boolean } | null;
      if (lease?.unsupported) return;
      watching = !!lease?.watching;
    } catch {
      /* Optional preview. The independent visibility timer stays active. */
    }
    if (!active) return;
    const delay = watching ? 12000 : delays[failures];
    failures = watching ? 0 : Math.min(failures + 1, delays.length - 1);
    timer = setTimeout(() => void renew(), delay);
  }
  void renew();
  return () => {
    active = false;
    clearTimeout(timer);
    stop();
  };
}
export function useGithubRefresh(
  client: Client | null,
  source: Source,
  kind: GithubKind,
  active: GithubItem | undefined,
  visible: boolean,
  events: boolean,
  running: boolean,
) {
  const cache = useQueryClient();
  const { cwd, scope, serverId } = source;
  const url = active?.url;
  const number = active?.number;
  useEffect(() => {
    if (!visible || !client) return;
    const target = { cwd, scope, serverId };
    function refresh(changes: number) {
      const update = (key: unknown[]) =>
        void cache.invalidateQueries(
          { queryKey: key, exact: key.length === 7 && key[5] !== "list" },
          { cancelRefetch: false },
        );
      if (changes & 1) {
        update(githubKey(target, kind, "list").slice(0, 6));
        if (url) update(githubKey(target, kind, "detail", url));
      }
      if (changes & 2 && url && kind === "pr") update(githubKey(target, kind, "timeline", url));
    }
    const unsubscribe =
      events && number && kind === "pr" && url?.startsWith("https://github.com/")
        ? subscribePull(client, { cwd, url, number }, refresh)
        : undefined;
    let activeView = true;
    const poll = setInterval(
      async () => {
        if (scope) {
          const queryKey = ["github-identity", serverId, cwd];
          await cache.invalidateQueries({ queryKey });
          const account = cache.getQueryState(queryKey);
          if (!activeView || account?.error || (account?.data && account.data !== scope)) return;
        }
        refresh(3);
        void cache.invalidateQueries(
          { queryKey: githubKey(target, kind === "pr" ? "issue" : "pr", "list").slice(0, 6) },
          { cancelRefetch: false },
        );
      },
      running ? 20000 : 60000,
    );
    return () => {
      activeView = false;
      unsubscribe?.();
      clearInterval(poll);
    };
  }, [client, visible, cwd, scope, serverId, kind, url, number, cache, events, running]);
}
