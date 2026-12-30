import { describe, expect, it } from "vitest";
import type { WorkspaceStorageEntry } from "@ait/protocol/workspace-storage";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import {
  archiveEffect,
  archiveOrder,
  buildStorageRows,
  hasUncommittedChanges,
  measuredTotal,
  scanProgress,
  strands,
  summarizeLayerFsStores,
  unlistedWorkspaces,
} from "./model";

const GIB = 1024 ** 3;

function workspace(id: string, fields: Partial<WorkspaceDescriptor> = {}): WorkspaceDescriptor {
  return {
    id,
    projectId: "prj_1",
    projectDisplayName: "ait",
    projectRootPath: "/repo",
    workspaceDirectory: `/worktrees/${id}`,
    projectKind: "git",
    workspaceKind: "worktree",
    name: id,
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
    ...fields,
  };
}

/** A worktree the host created unless told otherwise: archiving its last Workspace deletes it. */
function entry(workspaceId: string, fields: Partial<WorkspaceStorageEntry> = {}) {
  const path = fields.path ?? `/worktrees/${workspaceId}`;
  return {
    workspaceId,
    path,
    reclaimPath: path,
    status: "measured" as const,
    bytes: GIB,
    truncated: false,
    ...fields,
  };
}

function freed(rows: ReturnType<typeof buildStorageRows>, ...selected: string[]) {
  return archiveEffect(rows, new Set(selected)).freed;
}

describe("buildStorageRows", () => {
  it("lists the largest directory first, then what is still being measured, then what failed", () => {
    const rows = buildStorageRows(
      [
        entry("small", { bytes: GIB }),
        entry("gone", { status: "missing", bytes: null }),
        entry("waiting", { status: "pending", bytes: null }),
        entry("large", { bytes: 40 * GIB }),
        entry("unreadable", { status: "failed", bytes: null }),
        entry("medium", { bytes: 5 * GIB, truncated: true }),
      ],
      ["small", "gone", "waiting", "large", "unreadable", "medium"].map((id) => workspace(id)),
    );
    expect(rows.map((row) => row.workspaceId)).toEqual([
      "large",
      "medium",
      "small",
      "waiting",
      "gone",
      "unreadable",
    ]);
    expect(rows[1]).toMatchObject({ bytes: 5 * GIB, truncated: true });
    expect(rows[3]).toMatchObject({ status: "pending", bytes: null, truncated: false });
    expect(scanProgress(rows)).toEqual({ done: 5, total: 6 });
  });

  it("leaves out a Workspace this client no longer has or is already archiving", () => {
    const rows = buildStorageRows(
      [entry("kept"), entry("archived"), entry("leaving")],
      [workspace("kept"), workspace("leaving", { archivingAt: "2026-12-22T10:00:00Z" })],
    );
    expect(rows.map((row) => row.workspaceId)).toEqual(["kept"]);
  });

  it("does not show a size for an entry the host called measured without one", () => {
    const [row] = buildStorageRows(
      [entry("odd", { bytes: null, truncated: true })],
      [workspace("odd")],
    );
    expect(row).toMatchObject({ status: "failed", bytes: null, truncated: false });
  });

  it("orders equal sizes by name so the list does not jump between polls", () => {
    const rows = buildStorageRows([entry("b"), entry("a")], [workspace("b"), workspace("a")]);
    expect(rows.map((row) => row.workspaceId)).toEqual(["a", "b"]);
  });
});

describe("totals", () => {
  const rows = buildStorageRows(
    [
      entry("worktree", { bytes: 10 * GIB }),
      entry("first", { path: "/worktrees/shared", bytes: 4 * GIB }),
      entry("second", { path: "/worktrees/shared", bytes: 4 * GIB }),
      entry("checkout", { path: "/repo", bytes: 30 * GIB, reclaimPath: null }),
      entry("waiting", { status: "pending", bytes: null }),
    ],
    ["worktree", "first", "second", "checkout", "waiting"].map((id) => workspace(id)),
  );

  it("counts a directory several Workspaces share once", () => {
    expect(measuredTotal(rows)).toEqual({ bytes: 44 * GIB, exact: true });
  });

  it("is a lower bound when the host stopped counting one of the directories", () => {
    const partial = buildStorageRows(
      [entry("huge", { bytes: 30 * GIB, truncated: true }), entry("small")],
      [workspace("huge"), workspace("small")],
    );
    expect(measuredTotal(partial)).toEqual({ bytes: 31 * GIB, exact: false });
    expect(freed(partial, "huge")).toEqual({ bytes: 30 * GIB, exact: false });
    expect(freed(partial, "small")).toEqual({ bytes: GIB, exact: true });
  });

  it("frees only directories the host deletes", () => {
    expect(freed(rows, "worktree", "checkout")).toEqual({ bytes: 10 * GIB, exact: true });
    expect(archiveEffect(rows, new Set(["checkout"])).deleted).toEqual([]);
    expect(archiveEffect(rows, new Set()).deleted).toEqual([]);
  });

  it("frees a shared directory only when every Workspace using it is selected", () => {
    expect(archiveEffect(rows, new Set(["first"])).deleted).toEqual([]);
    expect(freed(rows, "first", "second")).toEqual({ bytes: 4 * GIB, exact: true });
  });

  it("deletes a directory that has no size yet, and says the size is unknown", () => {
    const effect = archiveEffect(rows, new Set(["waiting"]));
    expect(effect.deleted.map((directory) => directory.path)).toEqual(["/worktrees/waiting"]);
    expect(effect.freed).toEqual({ bytes: 0, exact: false });
    const unreadable = buildStorageRows(
      [entry("blocked", { status: "failed", bytes: null }), entry("worktree")],
      [workspace("blocked"), workspace("worktree")],
    );
    expect(freed(unreadable, "blocked", "worktree")).toEqual({ bytes: GIB, exact: false });
  });

  it("still announces a directory the scan did not find, with nothing to free", () => {
    // It may be back by the time of the archive, on a disk that was unplugged during the scan.
    const gone = buildStorageRows(
      [entry("gone", { status: "missing", bytes: null }), entry("worktree")],
      [workspace("gone"), workspace("worktree")],
    );
    const alone = archiveEffect(gone, new Set(["gone"]));
    expect(alone.deleted).toMatchObject([{ path: "/worktrees/gone", missing: true }]);
    expect(alone.deleted[0]?.rows.map((row) => row.workspaceId)).toEqual(["gone"]);
    expect(alone.freed).toEqual({ bytes: 0, exact: true });
    const both = archiveEffect(gone, new Set(["gone", "worktree"]));
    expect(both.deleted.map((directory) => directory.missing)).toEqual([false, true]);
    expect(both.freed).toEqual({ bytes: GIB, exact: true });
  });

  it("names the Workspaces that appear to keep a directory, without calling it kept for sure", () => {
    const shared = archiveEffect(rows, new Set(["first", "worktree"]));
    expect(shared.deleted.map((directory) => directory.path)).toEqual(["/worktrees/worktree"]);
    expect(shared.held).toHaveLength(1);
    expect(shared.held[0]).toMatchObject({ path: "/worktrees/shared", users: ["second"] });
    expect(shared.held[0]?.rows.map((row) => row.workspaceId)).toEqual(["first"]);
    expect(archiveEffect(rows, new Set(["first", "second"])).held).toEqual([]);
    // The host owns no directory for a Workspace on the user's own checkout: nothing is held.
    expect(archiveEffect(rows, new Set(["checkout"])).held).toEqual([]);
    const later = [workspace("later", { workspaceDirectory: "/worktrees/worktree/packages/app" })];
    expect(archiveEffect(rows, new Set(["worktree"]), later).held).toMatchObject([
      { path: "/worktrees/worktree", users: ["later"] },
    ]);
  });

  it("keeps a directory a Workspace opened after the scan still uses", () => {
    const later = [
      workspace("later", { workspaceDirectory: "/worktrees/worktree" }),
      workspace("elsewhere", { workspaceDirectory: "/worktrees/worktree-2" }),
    ];
    expect(archiveEffect(rows, new Set(["worktree"]), later).deleted).toEqual([]);
    expect(archiveEffect(rows, new Set(["worktree"]), later.slice(1)).freed.bytes).toBe(10 * GIB);
  });

  describe("with a Workspace opened inside a super workspace", () => {
    const folder = "/worktrees/brave-otter";
    const nested = buildStorageRows(
      [
        entry("super", { path: folder, bytes: 20 * GIB }),
        entry("member", { path: `${folder}/api`, reclaimPath: folder, bytes: 8 * GIB }),
        entry("sibling", { path: "/worktrees/brave-otter-2", bytes: 3 * GIB }),
      ],
      [
        workspace("super", { superWorkspace: { members: [] } }),
        workspace("member"),
        workspace("sibling"),
      ],
    );

    it("counts the inner directory as part of the outer one", () => {
      expect(measuredTotal(nested)).toEqual({ bytes: 23 * GIB, exact: true });
    });

    it("frees the outer directory only when the Workspaces inside it are selected too", () => {
      expect(archiveEffect(nested, new Set(["super"])).deleted).toEqual([]);
      expect(archiveEffect(nested, new Set(["member"])).deleted).toEqual([]);
      const both = archiveEffect(nested, new Set(["super", "member"]));
      expect(both.freed).toEqual({ bytes: 20 * GIB, exact: true });
      expect(both.deleted).toHaveLength(1);
      expect(both.deleted[0]).toMatchObject({ path: folder, wholeFolder: true });
      expect(both.deleted[0]?.rows.map((row) => row.workspaceId)).toEqual(["super", "member"]);
      expect(freed(nested, "sibling")).toEqual({ bytes: 3 * GIB, exact: true });
      expect(archiveEffect(nested, new Set(["sibling"])).deleted[0]?.wholeFolder).toBe(false);
    });

    it("deletes the whole folder with the last Workspace in it, whatever its own size", () => {
      // The super workspace was archived earlier; its directory stayed for the Workspace in it.
      const last = buildStorageRows(
        [entry("member", { path: `${folder}/api`, reclaimPath: folder, bytes: 8 * GIB })],
        [workspace("member")],
      );
      const effect = archiveEffect(last, new Set(["member"]));
      expect(effect.deleted).toHaveLength(1);
      expect(effect.deleted[0]).toMatchObject({
        path: folder,
        wholeFolder: true,
        size: { bytes: 8 * GIB, exact: false },
      });
    });

    it("takes a Workspace opened on the folder itself for the whole folder, not for a worktree", () => {
      // The super workspace was archived earlier; someone opened its directory as a plain one.
      const plain = buildStorageRows(
        [entry("plain", { path: folder, bytes: 20 * GIB })],
        [workspace("plain", { workspaceKind: "directory" })],
      );
      const [directory] = archiveEffect(plain, new Set(["plain"])).deleted;
      expect(directory).toMatchObject({ path: folder, wholeFolder: true, repositories: [] });
      expect(directory?.size).toEqual({ bytes: 20 * GIB, exact: true });
    });

    it("names the selected repositories that are deleted with their commits", () => {
      // A clone inside the folder keeps its history in its own `.git`, unlike a member worktree.
      const mixed = buildStorageRows(
        [
          entry("member", { path: `${folder}/api`, reclaimPath: folder, bytes: 8 * GIB }),
          entry("clone", { path: `${folder}/notes`, reclaimPath: folder, bytes: GIB }),
        ],
        [workspace("member"), workspace("clone", { workspaceKind: "local_checkout" })],
      );
      const [directory] = archiveEffect(mixed, new Set(["member", "clone"])).deleted;
      expect(directory?.repositories.map((row) => row.workspaceId)).toEqual(["clone"]);
      expect(directory?.size).toEqual({ bytes: 9 * GIB, exact: false });
      expect(archiveEffect(nested, new Set(["super", "member"])).deleted[0]?.repositories).toEqual(
        [],
      );
    });

    it("keeps a directory apart from one whose name only starts the same", () => {
      const windows = buildStorageRows(
        [
          entry("outer", { path: "C:\\worktrees\\otter", bytes: 5 * GIB }),
          entry("inner", { path: "C:\\worktrees\\otter\\api", bytes: 2 * GIB }),
          entry("other", { path: "C:\\worktrees\\otter-2", bytes: GIB }),
        ],
        ["outer", "inner", "other"].map((id) => workspace(id)),
      );
      expect(measuredTotal(windows).bytes).toBe(6 * GIB);
    });

    it("counts everything once below a Workspace on the root directory", () => {
      const all = buildStorageRows(
        [
          entry("home", { path: "/", bytes: 500 * GIB, reclaimPath: null }),
          entry("super", { path: folder, bytes: 20 * GIB }),
        ],
        ["home", "super"].map((id) => workspace(id)),
      );
      expect(measuredTotal(all).bytes).toBe(500 * GIB);
      expect(freed(all, "super")).toEqual({ bytes: 20 * GIB, exact: true });
    });
  });
});

describe("archiveOrder", () => {
  it("archives a Workspace that owns nothing before the worktree around it", () => {
    // Archived after the worktree, the repository inside would have kept it on disk for good.
    const rows = buildStorageRows(
      [
        entry("worktree", { bytes: 10 * GIB }),
        entry("inside", { path: "/worktrees/worktree/vendor/lib", reclaimPath: null }),
        entry("other", { bytes: 2 * GIB }),
        entry("checkout", { path: "/repo", bytes: GIB / 2, reclaimPath: null }),
      ],
      [
        workspace("worktree"),
        workspace("inside", { workspaceKind: "local_checkout" }),
        workspace("other"),
        workspace("checkout", { workspaceKind: "local_checkout" }),
      ],
    );
    expect(rows.map((row) => row.workspaceId)).toEqual(["worktree", "other", "inside", "checkout"]);
    expect(archiveOrder(rows).map((row) => row.workspaceId)).toEqual([
      "inside",
      "checkout",
      "worktree",
      "other",
    ]);
    // What the dialog announces for that selection: the worktree goes once nothing is left in it,
    // and it is more than a worktree, since the repository inside goes with its commits.
    const effect = archiveEffect(rows, new Set(["worktree", "inside"]));
    expect(effect.freed).toEqual({ bytes: 10 * GIB, exact: true });
    expect(effect.deleted[0]).toMatchObject({ path: "/worktrees/worktree", wholeFolder: true });
    expect(effect.deleted[0]?.repositories.map((row) => row.workspaceId)).toEqual(["inside"]);
  });
});

describe("strands", () => {
  const rows = buildStorageRows(
    [
      entry("worktree"),
      entry("twin", { path: "/worktrees/worktree" }),
      entry("inside", { path: "/worktrees/worktree/vendor/lib", reclaimPath: null }),
      entry("checkout", { path: "/repo", reclaimPath: null }),
    ],
    ["worktree", "twin", "inside", "checkout"].map((id) => workspace(id)),
  );
  const row = (id: string) => rows.find((item) => item.workspaceId === id)!;

  it("is true of a Workspace left inside a directory it does not own", () => {
    expect(strands(row("worktree"), row("inside"))).toBe(true);
  });

  it("is false of a Workspace that owns the directory too, or is not in it", () => {
    // Archiving `twin` later deletes the directory, so nothing is left behind.
    expect(strands(row("worktree"), row("twin"))).toBe(false);
    expect(strands(row("worktree"), row("checkout"))).toBe(false);
    expect(strands(row("inside"), row("worktree"))).toBe(false);
  });
});

describe("unlistedWorkspaces", () => {
  it("names the Workspaces the scan does not cover", () => {
    const known = [
      workspace("scanned"),
      workspace("new"),
      workspace("leaving", { archivingAt: "2026-12-22T10:00:00Z" }),
    ];
    expect(unlistedWorkspaces([entry("scanned")], known).map((item) => item.id)).toEqual(["new"]);
  });
});

describe("hasUncommittedChanges", () => {
  const git = { isDirty: false, aheadOfOrigin: 0 } as WorkspaceDescriptor["gitRuntime"];

  it("is true for changes that are not committed, whatever kind of Workspace holds them", () => {
    expect(hasUncommittedChanges(workspace("clean", { gitRuntime: git }))).toBe(false);
    expect(
      hasUncommittedChanges(workspace("dirty", { gitRuntime: { ...git!, isDirty: true } })),
    ).toBe(true);
    expect(
      hasUncommittedChanges(workspace("diff", { diffStat: { additions: 1, deletions: 0 } })),
    ).toBe(true);
    expect(
      hasUncommittedChanges(
        workspace("local", {
          workspaceKind: "local_checkout",
          gitRuntime: { ...git!, isDirty: true },
        }),
      ),
    ).toBe(true);
  });

  it("is false for commits that are only unpushed: they stay on their branch", () => {
    expect(
      hasUncommittedChanges(workspace("ahead", { gitRuntime: { ...git!, aheadOfOrigin: 2 } })),
    ).toBe(false);
  });
});

describe("summarizeLayerFsStores", () => {
  it("returns null when no LayerFS stores are present", () => {
    expect(summarizeLayerFsStores([])).toBeNull();
  });

  it("aggregates logical vs physical sizes, savings percentage, and compaction flags", () => {
    const rows = buildStorageRows(
      [
        entry("a", { bytes: 5 * GIB, layerfsStore: "store-1" }),
        entry("b", { bytes: 5 * GIB, layerfsStore: "store-1" }),
      ],
      [workspace("a"), workspace("b")],
    );
    expect(rows[0]?.layerfsStore).toBe("store-1");
    const summary = summarizeLayerFsStores(
      [
        {
          store: "store-1",
          physicalBytes: 2 * GIB,
          logicalBytes: 10 * GIB,
          storedBytes: 1.5 * GIB,
          reusableBytes: 0.5 * GIB,
          mountedWorkspaces: 2,
          needsCompact: true,
        },
        {
          store: "store-2",
          physicalBytes: 1 * GIB,
          logicalBytes: 2 * GIB,
          storedBytes: 1 * GIB,
          reusableBytes: 0,
          mountedWorkspaces: 1,
          needsCompact: false,
        },
      ],
      rows,
    );
    expect(summary).toMatchObject({
      logicalBytes: 12 * GIB,
      physicalBytes: 3 * GIB,
      storedBytes: 2.5 * GIB,
      savedBytes: 9 * GIB,
      savedPercent: 75,
      reusableBytes: 0.5 * GIB,
      mountedWorkspaces: 3,
      needsCompact: true,
    });
  });
});
