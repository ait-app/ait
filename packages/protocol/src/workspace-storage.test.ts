import { expect, it } from "vitest";
import { SessionInboundMessageSchema, WSOutboundMessageSchema } from "./messages.js";
import { validateWSOutboundMessage } from "./validation/ws-outbound.js";
import {
  WORKSPACE_STORAGE_MAINTENANCE_METHODS,
  WORKSPACE_STORAGE_METHODS,
  WorkspaceStorageSchema,
} from "./workspace-storage.js";

function outbound(type: string, payload: Record<string, unknown>) {
  const message = { type: "session", message: { type, payload: { ...payload, requestId: "r1" } } };
  // The app validates with the generated validator; both must agree.
  expect(validateWSOutboundMessage(message).success).toBe(
    WSOutboundMessageSchema.safeParse(message).success,
  );
  return WSOutboundMessageSchema.safeParse(message);
}

const measured = {
  workspaceId: "wks_1",
  path: "/home/me/.ait/worktrees/abc/blue-fox",
  reclaimPath: "/home/me/.ait/worktrees/abc/blue-fox",
  status: "measured",
  bytes: 48_318_382_080,
  truncated: false,
};
const pending = { ...measured, workspaceId: "wks_2", status: "pending", bytes: null };

it("declares the storage and maintenance methods", () => {
  expect(WORKSPACE_STORAGE_METHODS).toEqual([
    "workspace.storage.get.request",
    "workspace.storage.scan.request",
  ]);
  expect(WORKSPACE_STORAGE_MAINTENANCE_METHODS).toEqual([
    "workspace.storage.compact.request",
    "workspace.storage.doctor.request",
  ]);
});

it("validates storage and maintenance requests", () => {
  for (const type of WORKSPACE_STORAGE_METHODS) {
    expect(SessionInboundMessageSchema.safeParse({ type, requestId: "r1" }).success).toBe(true);
    expect(SessionInboundMessageSchema.safeParse({ type }).success).toBe(false);
  }
  for (const type of WORKSPACE_STORAGE_MAINTENANCE_METHODS) {
    expect(SessionInboundMessageSchema.safeParse({ type, requestId: "r1" }).success).toBe(true);
    expect(
      SessionInboundMessageSchema.safeParse({ type, requestId: "r1", pool: "pool-1" }).success,
    ).toBe(true);
    expect(SessionInboundMessageSchema.safeParse({ type, requestId: "r1", pool: "" }).success).toBe(
      false,
    );
  }
});

it("reads a host that has not scanned, a running scan and a finished one", () => {
  const idle = { state: "idle", startedAt: null, completedAt: null, entries: [] };
  expect(outbound("workspace.storage.get.response", idle).success).toBe(true);
  const scanning = {
    state: "scanning",
    startedAt: "2026-12-22T10:00:00.000Z",
    completedAt: null,
    entries: [measured, pending],
  };
  expect(outbound("workspace.storage.scan.response", scanning).success).toBe(true);
  expect(outbound("workspace.storage.get.response", scanning).success).toBe(true);
  const complete = {
    ...scanning,
    state: "complete",
    completedAt: "2026-12-22T10:00:09.000Z",
    entries: [
      measured,
      { ...pending, status: "missing" },
      { ...pending, workspaceId: "wks_3", status: "failed" },
      { ...measured, workspaceId: "wks_4", reclaimPath: null, truncated: true },
      // A Workspace opened inside a super workspace directory: the folder around it is deleted.
      { ...measured, workspaceId: "wks_5", reclaimPath: "/home/me/.ait/worktrees/brave-otter" },
    ],
  };
  expect(WorkspaceStorageSchema.parse(complete).entries).toHaveLength(5);
  expect(outbound("workspace.storage.get.response", complete).success).toBe(true);
});

it("rejects sizes and states a client could not show", () => {
  const snapshot = { state: "complete", entries: [measured] };
  expect(outbound("workspace.storage.get.response", snapshot).success).toBe(true);
  for (const entry of [
    { ...measured, bytes: -1 },
    { ...measured, bytes: 1.5 },
    { ...measured, status: "measuring" },
    { ...measured, workspaceId: "" },
    // Whether archiving deletes files is never guessed from a missing field.
    { ...measured, reclaimPath: undefined },
    { ...measured, reclaimPath: true },
  ]) {
    expect(
      outbound("workspace.storage.get.response", { ...snapshot, entries: [entry] }).success,
    ).toBe(false);
  }
  expect(outbound("workspace.storage.get.response", { ...snapshot, state: "paused" }).success).toBe(
    false,
  );
  expect(outbound("workspace.storage.get.response", { state: "idle" }).success).toBe(false);
});

it("validates shared pool summaries, compact responses, and doctor responses", () => {
  const pool = {
    pool: "repo-pool-1",
    physicalBytes: 2_048_000,
    logicalBytes: 10_240_000,
    storedBytes: 1_536_000,
    reusableBytes: 512_000,
    activeWorkspaces: 3,
    needsCompact: true,
  };
  const withPools = {
    state: "complete",
    startedAt: "2026-12-30T10:00:00.000Z",
    completedAt: "2026-12-30T10:00:01.000Z",
    entries: [{ ...measured, sharedPool: "repo-pool-1" }],
    sharedPools: [pool],
  };
  expect(outbound("workspace.storage.get.response", withPools).success).toBe(true);
  expect(
    outbound("workspace.storage.compact.response", {
      outcomes: [
        {
          pool: "repo-pool-1",
          freedBytes: 512_000,
          physicalBytesBefore: 2_048_000,
          physicalBytesAfter: 1_536_000,
          busyWorkspaces: 0,
        },
      ],
      sharedPools: [{ ...pool, physicalBytes: 1_536_000, reusableBytes: 0, needsCompact: false }],
    }).success,
  ).toBe(true);
  expect(
    outbound("workspace.storage.doctor.response", {
      outcomes: [
        { pool: "repo-pool-1", ok: true },
        { pool: "repo-pool-2", ok: false, message: "corrupt pack" },
      ],
    }).success,
  ).toBe(true);
  expect(
    outbound("workspace.storage.get.response", {
      ...withPools,
      entries: [{ ...measured, sharedPool: "" }],
    }).success,
  ).toBe(false);
});
