import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkspaceLabelDefinition } from "@ait/protocol/workspace-labels";
import { useWorkspaceLabels, workspaceLabels } from "./index";

vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));

type ConnectInput = Parameters<typeof workspaceLabels.connect>[0];

interface Handlers {
  snapshot: (payload: unknown) => void;
  update: (message: unknown) => void;
  error: (error: unknown) => void;
}

function listPayload(
  labels: WorkspaceLabelDefinition[],
  sync: { mode?: "snapshot" | "delta"; headSeq: number; removals?: { name: string }[] },
) {
  return {
    requestId: "request",
    labels,
    sync: {
      mode: sync.mode ?? "snapshot",
      generation: "gen-1",
      headSeq: sync.headSeq,
      removals: sync.removals ?? [],
    },
  };
}

function createClient() {
  let handlers: Handlers | null = null;
  const release = vi.fn(async () => undefined);
  const client = {
    observeWorkspaceLabels: vi.fn(() => ({
      subscribe: (next: Handlers) => {
        handlers = next;
      },
      release,
      ready: Promise.resolve(),
    })),
    listWorkspaceLabels: vi.fn(),
    setWorkspaceLabel: vi.fn(),
    updateWorkspaceLabel: vi.fn(),
    deleteWorkspaceLabel: vi.fn(),
    inspectWorkspaceLabelDelete: vi.fn(),
  };
  return {
    client,
    release,
    emit: () => {
      if (!handlers) throw new Error("the controller has not subscribed");
      return handlers;
    },
  };
}

let nextHost = 0;
let serverId = "";

async function connect(fake: ReturnType<typeof createClient>, supportsWorkspaceLabels = true) {
  await workspaceLabels.connect({
    serverId,
    client: fake.client as unknown as ConnectInput["client"],
    supportsWorkspaceLabels,
  });
}

function host() {
  return useWorkspaceLabels.getState().hosts[serverId];
}

const urgent: WorkspaceLabelDefinition = { name: "Urgent", color: "red" };
const blocked: WorkspaceLabelDefinition = { name: "Blocked", color: "amber" };

beforeEach(() => {
  nextHost += 1;
  serverId = `controller-host-${nextHost}`;
});

afterEach(() => {
  workspaceLabels.disconnect(serverId);
});

describe("workspace labels controller", () => {
  test("publishes the subscribed catalog and applies in-order upserts, renames and removals", async () => {
    const fake = createClient();
    await connect(fake);
    expect(host()).toBeUndefined();

    fake.emit().snapshot(listPayload([urgent, blocked], { headSeq: 4 }));
    expect(host()).toEqual({ serverId, status: "online", error: null, labels: [urgent, blocked] });

    fake.emit().update({
      type: "workspace.label.update",
      payload: {
        kind: "upsert",
        label: { name: "Critical", color: "sky" },
        previousName: "urgent",
        generation: "gen-1",
        seq: 5,
      },
    });
    expect(host()?.labels).toEqual([blocked, { name: "Critical", color: "sky" }]);

    fake.emit().update({
      type: "workspace.label.update",
      payload: {
        kind: "upsert",
        label: { name: "Later", color: "teal" },
        generation: "gen-1",
        seq: 6,
      },
    });
    fake.emit().update({
      type: "workspace.label.update",
      payload: { kind: "remove", name: "BLOCKED", generation: "gen-1", seq: 7 },
    });
    expect(host()?.labels).toEqual([
      { name: "Critical", color: "sky" },
      { name: "Later", color: "teal" },
    ]);
    expect(fake.client.listWorkspaceLabels).not.toHaveBeenCalled();
  });

  test("re-lists from its cursor when an update skips a sequence or changes generation", async () => {
    const fake = createClient();
    await connect(fake);
    fake.emit().snapshot(listPayload([urgent, blocked], { headSeq: 4 }));
    fake.client.listWorkspaceLabels.mockResolvedValue(
      listPayload([{ name: "Later", color: "teal" }], {
        mode: "delta",
        headSeq: 9,
        removals: [{ name: "urgent" }],
      }),
    );

    fake.emit().update({
      type: "workspace.label.update",
      payload: { kind: "remove", name: "Blocked", generation: "gen-1", seq: 8 },
    });

    // The out-of-order removal is not applied; the delta the host answers with is.
    expect(host()?.labels).toEqual([urgent, blocked]);
    await vi.waitFor(() =>
      expect(host()?.labels).toEqual([blocked, { name: "Later", color: "teal" }]),
    );
    expect(fake.client.listWorkspaceLabels).toHaveBeenCalledWith({
      sync: { generation: "gen-1", afterSeq: 4 },
    });

    fake.emit().update({
      type: "workspace.label.update",
      payload: { kind: "remove", name: "Blocked", generation: "gen-2", seq: 10 },
    });
    await vi.waitFor(() => expect(fake.client.listWorkspaceLabels).toHaveBeenCalledTimes(2));
    expect(fake.client.listWorkspaceLabels).toHaveBeenLastCalledWith({
      sync: { generation: "gen-1", afterSeq: 9 },
    });
  });

  test("ignores other messages on the stream and an update that arrives before any catalog", async () => {
    const fake = createClient();
    fake.client.listWorkspaceLabels.mockResolvedValue(listPayload([urgent], { headSeq: 1 }));
    await connect(fake);

    fake.emit().update({ type: "workspace.update", payload: {} });
    expect(host()).toBeUndefined();
    expect(fake.client.listWorkspaceLabels).not.toHaveBeenCalled();

    fake.emit().update({
      type: "workspace.label.update",
      payload: { kind: "upsert", label: blocked, generation: "gen-1", seq: 1 },
    });
    await vi.waitFor(() => expect(host()?.labels).toEqual([urgent]));
    expect(fake.client.listWorkspaceLabels).toHaveBeenCalledWith({ sync: undefined });
  });

  test("keeps the last catalog and records why the stream failed", async () => {
    const fake = createClient();
    await connect(fake);
    fake.emit().snapshot(listPayload([urgent], { headSeq: 1 }));

    fake.emit().error(new Error("subscription rejected"));
    expect(host()).toEqual({
      serverId,
      status: "online",
      error: "subscription rejected",
      labels: [urgent],
    });

    fake.emit().error("closed");
    expect(host()?.error).toBe("workspaceLabels.errors.load");
  });

  test("refreshes instead of resubscribing when the same client reconnects", async () => {
    const fake = createClient();
    await connect(fake);
    fake.emit().snapshot(listPayload([urgent], { headSeq: 1 }));
    fake.client.listWorkspaceLabels.mockResolvedValueOnce(
      listPayload([blocked], { mode: "delta", headSeq: 2 }),
    );

    await connect(fake);

    expect(fake.client.observeWorkspaceLabels).toHaveBeenCalledTimes(1);
    expect(fake.release).not.toHaveBeenCalled();
    expect(host()?.labels).toEqual([urgent, blocked]);

    fake.client.listWorkspaceLabels.mockRejectedValueOnce(new Error("list timed out"));
    await expect(connect(fake)).rejects.toThrow("list timed out");
    expect(host()).toMatchObject({
      status: "online",
      error: "list timed out",
      labels: [urgent, blocked],
    });

    fake.client.listWorkspaceLabels.mockRejectedValueOnce("gone");
    await expect(connect(fake)).rejects.toBe("gone");
    expect(host()?.error).toBe("workspaceLabels.errors.load");
  });

  test("drops a refresh that answers after the host moved to another client", async () => {
    const first = createClient();
    await connect(first);
    first.emit().snapshot(listPayload([urgent], { headSeq: 1 }));
    let answer: (payload: unknown) => void = () => undefined;
    first.client.listWorkspaceLabels.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const staleRefresh = connect(first);

    const second = createClient();
    await connect(second);
    expect(first.release).toHaveBeenCalledTimes(1);
    second.emit().snapshot(listPayload([blocked], { headSeq: 1 }));

    answer(listPayload([{ name: "Stale", color: "pink" }], { headSeq: 7 }));
    await staleRefresh;
    expect(host()?.labels).toEqual([blocked]);
  });

  test("marks an old host unsupported without subscribing, and offline once it disconnects", async () => {
    const fake = createClient();
    await connect(fake, false);

    expect(fake.client.observeWorkspaceLabels).not.toHaveBeenCalled();
    expect(host()).toEqual({ serverId, status: "unsupported", error: null, labels: [] });
    await expect(
      workspaceLabels.update({ serverId, name: "Urgent", color: "sky" }),
    ).rejects.toThrow("workspaceLabels.manage.offline");

    workspaceLabels.disconnect(serverId);
    expect(host()?.status).toBe("offline");
  });

  test("keeps the catalog readable after disconnecting and tolerates a failed release", async () => {
    const fake = createClient();
    fake.release.mockRejectedValue(new Error("socket closed"));
    await connect(fake);
    fake.emit().snapshot(listPayload([urgent], { headSeq: 1 }));

    workspaceLabels.disconnect(serverId);

    expect(fake.release).toHaveBeenCalledTimes(1);
    expect(host()).toEqual({ serverId, status: "offline", error: null, labels: [urgent] });
  });

  test("routes each mutation to the host's client and returns its answer", async () => {
    const fake = createClient();
    await connect(fake);
    fake.client.setWorkspaceLabel.mockResolvedValue({ workspaceLabels: ["Urgent"] });
    fake.client.updateWorkspaceLabel.mockResolvedValue({ label: urgent });
    fake.client.inspectWorkspaceLabelDelete.mockResolvedValue({ affectedWorkspaceCount: 2 });
    fake.client.deleteWorkspaceLabel.mockResolvedValue({ deleted: true });

    const assignment = { serverId, workspaceId: "ws-1", label: urgent, assigned: true };
    await expect(workspaceLabels.setAssignment(assignment)).resolves.toEqual({
      workspaceLabels: ["Urgent"],
    });
    expect(fake.client.setWorkspaceLabel).toHaveBeenCalledWith(assignment);

    const update = { serverId, name: "Urgent", newName: "Critical" };
    await expect(workspaceLabels.update(update)).resolves.toEqual({ label: urgent });
    expect(fake.client.updateWorkspaceLabel).toHaveBeenCalledWith(update);

    await expect(workspaceLabels.inspectDelete({ serverId, name: "Urgent" })).resolves.toEqual({
      affectedWorkspaceCount: 2,
    });
    expect(fake.client.inspectWorkspaceLabelDelete).toHaveBeenCalledWith({
      serverId,
      name: "Urgent",
    });

    await expect(workspaceLabels.delete({ serverId, name: "Urgent" })).resolves.toEqual({
      deleted: true,
    });
    expect(fake.client.deleteWorkspaceLabel).toHaveBeenCalledWith({ serverId, name: "Urgent" });
  });

  test("re-lists the catalog after a failed mutation and still reports the mutation's error", async () => {
    const fake = createClient();
    await connect(fake);
    fake.emit().snapshot(listPayload([urgent], { headSeq: 1 }));
    fake.client.deleteWorkspaceLabel.mockRejectedValue(new Error("label is in use"));
    fake.client.listWorkspaceLabels.mockResolvedValueOnce(
      listPayload([urgent, blocked], { headSeq: 3 }),
    );

    await expect(workspaceLabels.delete({ serverId, name: "Urgent" })).rejects.toThrow(
      "label is in use",
    );
    expect(host()?.labels).toEqual([urgent, blocked]);

    // A refresh that fails too must not replace the error the user needs to see.
    fake.client.listWorkspaceLabels.mockRejectedValueOnce(new Error("list timed out"));
    await expect(workspaceLabels.delete({ serverId, name: "Urgent" })).rejects.toThrow(
      "label is in use",
    );
    expect(host()?.error).toBe("list timed out");
  });
});
