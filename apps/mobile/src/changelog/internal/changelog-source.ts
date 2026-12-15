import { useCallback, useEffect, useState } from "react";
import Constants from "expo-constants";
import { parseChangelog, type ChangelogRelease } from "./parse-changelog";

const CHANGELOG_URL = "https://raw.githubusercontent.com/ait-app/ait/main/CHANGELOG.md";

export type ChangelogState =
  | { status: "loading" }
  | { status: "ready"; releases: ChangelogRelease[] }
  | { status: "error" };

// Survives close/reopen so the second look paints without a spinner. The raw
// text is kept alongside the releases so an unchanged revalidation can be
// dropped: handing back an equal-but-new array would re-render every release.
const bundledMarkdown: unknown = Constants.expoConfig?.extra?.changelog;
const bundledReleases = typeof bundledMarkdown === "string" ? parseChangelog(bundledMarkdown) : [];
let cached: { markdown: string; releases: ChangelogRelease[] } | null =
  typeof bundledMarkdown === "string" && bundledReleases.length > 0
    ? { markdown: bundledMarkdown, releases: bundledReleases }
    : null;

export interface Changelog {
  state: ChangelogState;
  reload: () => void;
}

/**
 * Shows the released notes bundled with this build immediately (Unreleased is left out
 * of the bundle, see released-changelog.cjs), then
 * checks for newer release notes. Offline or unpublished builds remain usable.
 *
 * The daemon is not involved: release notes describe the app and must not
 * depend on which host happens to be connected.
 *
 * Every open refetches, because the whole point of opening it is a release that
 * shipped after this app started. A previous result stays on screen while that
 * happens, and survives a failed revalidation.
 */
export function useChangelog(enabled: boolean): Changelog {
  const [state, setState] = useState<ChangelogState>(readCache);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;

    const controller = new AbortController();
    setState(readCache());

    void (async () => {
      try {
        const response = await fetch(CHANGELOG_URL, { signal: controller.signal });
        if (!response.ok) throw new Error(`Changelog request failed: ${response.status}`);
        const markdown = await response.text();
        if (controller.signal.aborted) return;
        if (cached?.markdown === markdown) return;
        const releases = parseChangelog(markdown);
        if (releases.length === 0) throw new Error("Changelog has no releases");
        cached = { markdown, releases };
        setState({ status: "ready", releases });
      } catch {
        if (controller.signal.aborted) return;
        if (cached) return;
        setState({ status: "error" });
      }
    })();

    return () => controller.abort();
  }, [enabled, attempt]);

  const reload = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  return { state, reload };
}

function readCache(): ChangelogState {
  return cached ? { status: "ready", releases: cached.releases } : { status: "loading" };
}
