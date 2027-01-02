import type { TFunction } from "i18next";

export type BackgroundTaskKind = "schedule" | "shell" | "task";

export interface BackgroundTaskItem {
  id: string;
  kind: BackgroundTaskKind;
  summary: string;
  description?: string;
  isDaemon: boolean;
  startedAt?: string;
}

export interface BackgroundTasksSnapshot {
  waiting: boolean;
  tasks: BackgroundTaskItem[];
}

function parseKind(value: unknown): BackgroundTaskKind {
  if (value === "schedule" || value === "shell") {
    return value;
  }
  return "task";
}

/** Read a provider-reported `runtimeInfo.extra.backgroundTasks` snapshot without guessing. */
export function readBackgroundTasks(value: unknown): BackgroundTasksSnapshot | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.tasks)) {
    return null;
  }
  const tasks: BackgroundTaskItem[] = [];
  const seen = new Set<string>();
  for (const entry of raw.tasks) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const summary = typeof item.summary === "string" ? item.summary.trim() : "";
    if (!id || !summary || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const description =
      typeof item.description === "string" && item.description.trim()
        ? item.description.trim()
        : undefined;
    const startedAt =
      typeof item.startedAt === "string" && item.startedAt.trim()
        ? item.startedAt.trim()
        : undefined;
    tasks.push({
      id,
      kind: parseKind(item.kind),
      summary,
      description: description && description !== summary ? description : undefined,
      isDaemon: item.isDaemon === true,
      startedAt,
    });
  }
  if (tasks.length === 0) {
    return null;
  }
  return {
    waiting: raw.waiting === true && tasks.some((task) => !task.isDaemon),
    tasks,
  };
}

/** Concise footer status while a turn stays open waiting on non-daemon background tasks. */
export function formatWaitingBackgroundTasksFact(
  snapshot: BackgroundTasksSnapshot | null | undefined,
  t: TFunction,
): string | null {
  if (!snapshot?.waiting) {
    return null;
  }
  const holding = snapshot.tasks.filter((task) => !task.isDaemon);
  if (holding.length === 0) {
    return null;
  }
  const primary = holding[0].summary;
  if (holding.length === 1) {
    return t("agentControls.backgroundTasks.waitingSingle", { summary: primary });
  }
  return t("agentControls.backgroundTasks.waitingMultiple", {
    count: holding.length,
    summary: primary,
  });
}
