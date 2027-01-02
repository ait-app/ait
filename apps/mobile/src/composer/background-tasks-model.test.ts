import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import { formatWaitingBackgroundTasksFact, readBackgroundTasks } from "./background-tasks-model";

const t = ((key: string, params?: Record<string, unknown>) =>
  params ? `${key}:${JSON.stringify(params)}` : key) as unknown as TFunction;

describe("readBackgroundTasks", () => {
  it("returns null for absent, malformed, or empty payloads", () => {
    expect(readBackgroundTasks(null)).toBeNull();
    expect(readBackgroundTasks(undefined)).toBeNull();
    expect(readBackgroundTasks({})).toBeNull();
    expect(readBackgroundTasks({ waiting: true, tasks: [] })).toBeNull();
    expect(readBackgroundTasks({ waiting: true, tasks: [{ id: "", summary: "bad" }] })).toBeNull();
  });

  it("parses valid tasks, deduplicates IDs, and keeps waiting false for daemon-only tasks", () => {
    const parsed = readBackgroundTasks({
      waiting: true,
      tasks: [
        {
          id: "t-1",
          kind: "schedule",
          summary: "60m check",
          description: "Timer: 3600s",
          isDaemon: false,
          startedAt: "2026-12-28T10:38:10Z",
        },
        {
          id: "t-1",
          kind: "shell",
          summary: "duplicate ignored",
          isDaemon: false,
        },
        {
          id: "t-2",
          kind: "shell",
          summary: "Dev server",
          description: "Dev server",
          isDaemon: true,
        },
      ],
    });
    expect(parsed).toEqual({
      waiting: true,
      tasks: [
        {
          id: "t-1",
          kind: "schedule",
          summary: "60m check",
          description: "Timer: 3600s",
          isDaemon: false,
          startedAt: "2026-12-28T10:38:10Z",
        },
        {
          id: "t-2",
          kind: "shell",
          summary: "Dev server",
          description: undefined,
          isDaemon: true,
          startedAt: undefined,
        },
      ],
    });

    const daemonOnly = readBackgroundTasks({
      waiting: true,
      tasks: [{ id: "d-1", kind: "shell", summary: "Dev server", isDaemon: true }],
    });
    expect(daemonOnly?.waiting).toBe(false);
  });
});

describe("formatWaitingBackgroundTasksFact", () => {
  it("formats single and multiple non-daemon waiting tasks and ignores daemon-only runs", () => {
    expect(formatWaitingBackgroundTasksFact(null, t)).toBeNull();
    expect(
      formatWaitingBackgroundTasksFact(
        {
          waiting: false,
          tasks: [{ id: "t-1", kind: "schedule", summary: "60m check", isDaemon: false }],
        },
        t,
      ),
    ).toBeNull();

    expect(
      formatWaitingBackgroundTasksFact(
        {
          waiting: true,
          tasks: [
            { id: "d-1", kind: "shell", summary: "Dev server", isDaemon: true },
            { id: "t-1", kind: "schedule", summary: "60m check", isDaemon: false },
          ],
        },
        t,
      ),
    ).toBe('agentControls.backgroundTasks.waitingSingle:{"summary":"60m check"}');

    expect(
      formatWaitingBackgroundTasksFact(
        {
          waiting: true,
          tasks: [
            { id: "t-1", kind: "schedule", summary: "60m check", isDaemon: false },
            { id: "t-2", kind: "shell", summary: "Training loop", isDaemon: false },
          ],
        },
        t,
      ),
    ).toBe('agentControls.backgroundTasks.waitingMultiple:{"count":2,"summary":"60m check"}');
  });
});
