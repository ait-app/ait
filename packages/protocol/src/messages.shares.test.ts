import { describe, expect, it } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "./messages.js";

const groupId = "11111111-1111-4111-8111-111111111111";
const settingId = "22222222-2222-4222-8222-222222222222";
const shareId = "33333333-3333-4333-8333-333333333333";

describe("daemon share RPC messages", () => {
  it("accepts workspace, project, and node share mutations", () => {
    for (const [resourceKind, resourceKey] of [
      ["workspace", "workspace-1"],
      ["project", "project-1"],
      ["node", ""],
    ] as const) {
      expect(
        SessionInboundMessageSchema.parse({
          type: "share.set.request",
          requestId: `set-${resourceKind}`,
          resourceKind,
          resourceKey,
          groupId,
          permission: "operate",
          audience: "group",
          recipients: [],
          displayName: "Checkout",
        }),
      ).toMatchObject({ resourceKind, resourceKey, groupId });
      expect(
        SessionInboundMessageSchema.parse({
          type: "share.remove.request",
          requestId: `remove-${resourceKind}`,
          resourceKind,
          resourceKey,
          groupId,
        }),
      ).toMatchObject({ resourceKind, resourceKey, groupId });
    }
  });

  it("decodes persisted share state and group visibility from the daemon", () => {
    const message = SessionOutboundMessageSchema.parse({
      type: "share.list.response",
      payload: {
        requestId: "list-1",
        recentDevices: [
          { shareId, userId: settingId, deviceId: groupId, lastSeenAt: "2026-11-13T00:00:00Z" },
        ],
        timelineVisits: [
          {
            shareId,
            userId: settingId,
            openedAt: "2026-11-13T00:00:00Z",
            displayName: "Sam",
            deviceName: null,
            deviceId: groupId,
          },
          { shareId, userId: settingId, openedAt: "2026-11-12T00:00:00Z" },
        ],
        groups: [{ groupId, name: "Design", status: "active", myRole: "member" }],
        shares: [
          {
            resourceKind: "project",
            resourceKey: "project-1",
            groupId,
            permission: "operate",
            audience: "group",
            recipients: [],
            displayName: "Storefront",
            projectName: "Storefront",
            settingId,
            shareId,
            state: "accepted",
            missingRecipients: [],
          },
        ],
      },
    });
    expect(message.type).toBe("share.list.response");
    if (message.type !== "share.list.response") throw new Error("unexpected response");
    expect(message.payload.recentDevices?.[0].deviceId).toBe(groupId);
    expect(message.payload.timelineVisits?.[1].deviceId).toBeUndefined();
    expect(message.payload.timelineVisits?.[0]).toMatchObject({
      deviceId: groupId,
      shareId,
      userId: settingId,
      displayName: "Sam",
    });
    expect(message.payload.shares[0]).toMatchObject({ settingId, shareId, state: "accepted" });
    expect(message.payload.groups[0]).toMatchObject({ groupId, name: "Design" });
  });

  it("supports creating, displaying, and removing a share with no group", () => {
    const resource = { resourceKind: "node", resourceKey: "" };
    const set = {
      ...resource,
      type: "share.set.request",
      requestId: "set-direct",
      audience: "people",
      permission: "operate",
      recipients: [],
    };
    expect(SessionInboundMessageSchema.parse(set)).toEqual(set);
    const remove = { ...resource, type: "share.remove.request", requestId: "remove-direct" };
    expect(SessionInboundMessageSchema.parse(remove)).toEqual(remove);

    const created = {
      type: "share.set.response",
      payload: {
        requestId: "set-direct",
        share: {
          ...resource,
          groupId: null,
          audience: "people",
          permission: "operate",
          recipients: [],
          settingId,
          shareId,
          state: "accepted",
          missingRecipients: [],
        },
      },
    };
    expect(SessionOutboundMessageSchema.parse(created)).toEqual(created);
    const removed = {
      type: "share.remove.response",
      payload: { ...resource, requestId: "remove-direct", groupId: null, removed: true },
    };
    expect(SessionOutboundMessageSchema.parse(removed)).toEqual(removed);
  });

  it("rejects malformed identifiers at the desktop boundary", () => {
    expect(
      SessionInboundMessageSchema.safeParse({
        type: "share.set.request",
        requestId: "set-invalid",
        resourceKind: "workspace",
        resourceKey: "workspace-1",
        groupId: "not-a-group-id",
        permission: "operate",
        audience: "group",
        recipients: [],
      }).success,
    ).toBe(false);
  });
});

it("accepts explicit roles and rejects an owner grant or an arbitrary rule operation", () => {
  const base = {
    type: "share.set.request",
    requestId: "set",
    resourceKind: "workspace",
    resourceKey: "work",
    groupId,
    audience: "group",
  };
  for (const permission of ["viewer", "submitter", "collaborator", "operate"])
    expect(SessionInboundMessageSchema.safeParse({ ...base, permission }).success).toBe(true);
  for (const permission of [undefined, "admin", "owner", "unknown"])
    expect(SessionInboundMessageSchema.safeParse({ ...base, permission }).success).toBe(false);
  const rule = {
    subject: { device: groupId },
    operation: "terminal",
    when: "night",
    shareId,
    allow: false,
  };
  const set = (rules: unknown[]) =>
    SessionInboundMessageSchema.safeParse({ type: "rules.set.request", rules, requestId: "rules" })
      .success;
  expect(set([rule])).toBe(true);
  expect(set([{ ...rule, operation: "admin" }])).toBe(false);
  expect(set(Array(65).fill(rule))).toBe(false);
});
it("distinguishes keeping a device restriction from binding or clearing it", () => {
  const message = {
    type: "share.set.request",
    requestId: "update",
    resourceKind: "workspace",
    resourceKey: "work",
    permission: "viewer",
    audience: "people",
  };
  expect(SessionInboundMessageSchema.parse(message)).not.toHaveProperty("requiredDeviceId");
  for (const requiredDeviceId of [settingId, null]) {
    expect(SessionInboundMessageSchema.parse({ ...message, requiredDeviceId })).toMatchObject({
      requiredDeviceId,
    });
  }
  expect(
    SessionInboundMessageSchema.safeParse({ ...message, requiredDeviceId: "phone" }).success,
  ).toBe(false);
});

it("decodes only a task receipt without a conversation or generated output", () => {
  const task = {
    id: "task",
    title: "Fix sign-in",
    status: "running",
    createdAt: "2026-11-13T00:00:00Z",
  };
  const payload = { requestId: "submissions", tasks: [task] };
  const response = SessionOutboundMessageSchema.parse({
    type: "share.task.list.response",
    payload: { ...payload, tasks: [{ ...task, output: "private" }] },
  });
  expect(response.payload).toEqual(payload);
});

it("requires complete custom access and rejects obsolete permission strings", () => {
  const custom = {
    files: "view",
    download: false,
    agents: "own",
    control: "own",
    create: true,
    approve: false,
    terminal: "disabled",
    git: "local",
  };
  const setting = (permission: unknown) =>
    SessionInboundMessageSchema.safeParse({
      type: "share.set.request",
      requestId: "grant",
      resourceKind: "workspace",
      resourceKey: "work",
      permission,
      audience: "people",
    });
  expect(setting({ custom }).success).toBe(true);
  for (const permission of [
    "read",
    "write",
    "read_write",
    "custom",
    { custom: {} },
    { custom: { ...custom, git: "admin" } },
    { custom: { ...custom, extra: true } },
  ]) {
    expect(setting(permission).success).toBe(false);
  }
});
