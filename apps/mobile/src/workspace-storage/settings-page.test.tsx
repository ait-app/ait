/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceStorage, WorkspaceStorageEntry } from "@ait/protocol/workspace-storage";
import { i18n } from "@/i18n/i18next";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { WorkspaceStorageSettingsPage } from "./settings-page";

/**
 * The page with its real archive call: only the host (the scan hook, the archive request, the
 * confirmation dialog and the toast) is replaced.
 */
const mocks = vi.hoisted(() => ({
  hook: null as unknown,
  workspaces: new Map<string, unknown>(),
  hydrated: true,
  client: {} as null | object,
  confirmDialog: vi.fn(),
  archiveOptimistically: vi.fn(),
  toastError: vi.fn(),
  scan: vi.fn(),
  compact: vi.fn(),
  doctor: vi.fn(),
}));

vi.mock("./queries", () => ({ useWorkspaceStorage: () => mocks.hook }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({
      sessions: {
        host: { workspaces: mocks.workspaces, hasHydratedWorkspaces: mocks.hydrated },
      },
    }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getClient: () => mocks.client }),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock("@/workspace/workspace-archive", () => ({
  archiveWorkspaceOptimistically: mocks.archiveOptimistically,
}));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: mocks.toastError }),
}));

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
function entry(
  workspaceId: string,
  bytes: number | null,
  fields: Partial<WorkspaceStorageEntry> = {},
): WorkspaceStorageEntry {
  const path = fields.path ?? `/worktrees/${workspaceId}`;
  return {
    workspaceId,
    path,
    reclaimPath: path,
    status: bytes === null ? "pending" : "measured",
    bytes,
    truncated: false,
    ...fields,
  };
}

function show(storage: WorkspaceStorage | null, hook: Record<string, unknown> = {}) {
  mocks.hook = {
    storage,
    connected: true,
    supported: true,
    maintenanceSupported: true,
    restricted: false,
    loading: false,
    scanning: storage?.state === "scanning",
    error: null,
    scan: mocks.scan,
    compacting: false,
    compactResult: null,
    compactError: null,
    compact: mocks.compact,
    checking: false,
    doctorResult: null,
    doctorError: null,
    doctor: mocks.doctor,
    ...hook,
  };
}

function complete(entries: WorkspaceStorageEntry[]): WorkspaceStorage {
  return {
    state: "complete",
    startedAt: "2026-12-22T10:00:00.000Z",
    completedAt: "2026-12-22T10:00:09.000Z",
    entries,
  };
}

function known(...list: WorkspaceDescriptor[]) {
  mocks.workspaces = new Map(list.map((item) => [item.id, item]));
}

const page = () => render(<WorkspaceStorageSettingsPage serverId="host" />);
const text = (testID: string) => screen.getByTestId(testID).textContent;
const rowOrder = () =>
  [...document.querySelectorAll('[data-testid^="workspace-storage-row-"]')].map((row) =>
    row.getAttribute("data-testid")?.replace("workspace-storage-row-", ""),
  );
const isDisabled = (testID: string) =>
  screen.getByTestId(testID).getAttribute("aria-disabled") === "true";
const CLOSES = "Its agents and terminals are closed.";
const NOTHING_FREED = "No disk space is freed: archiving deletes no files.";
const COMMITS_STAY = "Commits on a branch stay in the worktree's repository.";
const WHOLE_FOLDER =
  "This is the last workspace in that folder, so everything in it is deleted. That includes every worktree with its uncommitted changes, and any repository cloned there with all its commits.";
const EVERYTHING_IN_THEM =
  "These folders are deleted with everything in them, which includes every worktree with its uncommitted changes and any repository cloned there with all its commits";
/** The question asked by the latest confirmation dialog. */
const asked = () => mocks.confirmDialog.mock.lastCall?.[0] as { title: string; message: string };
const archiveRow = async (id: string, dialogs = 1) => {
  fireEvent.click(screen.getByTestId(`workspace-storage-archive-${id}`));
  await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledTimes(dialogs));
  return asked().message;
};

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T10:05:00.000Z"));
  await i18n.changeLanguage("en");
  mocks.client = {};
  mocks.workspaces = new Map();
  mocks.hydrated = true;
  mocks.scan.mockReset();
  mocks.compact.mockReset();
  mocks.doctor.mockReset();
  mocks.confirmDialog.mockReset().mockResolvedValue(true);
  mocks.archiveOptimistically.mockReset().mockImplementation(async ({ workspace: target }) => {
    mocks.workspaces.delete(target.workspaceId);
  });
  mocks.toastError.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("before anything is measured", () => {
  it("offers to calculate and starts a scan when asked", () => {
    show({ state: "idle", startedAt: null, completedAt: null, entries: [] });
    page();
    expect(text("workspace-storage-notice")).toContain("Nothing has been measured yet");
    expect(text("workspace-storage-scan")).toBe("Calculate");
    expect(screen.queryByTestId("workspace-storage-list")).toBeNull();
    fireEvent.click(screen.getByTestId("workspace-storage-scan"));
    expect(mocks.scan).toHaveBeenCalledOnce();
  });

  it.each([
    [{ connected: false }, "Connect to this host to see workspace storage"],
    [{ supported: false }, "Update this host to see workspace storage."],
    [
      { supported: false, restricted: true },
      "Workspace storage is shown only to people who have access to the whole host.",
    ],
  ])("explains a host that cannot be measured (%o)", (hook, notice) => {
    show(null, hook);
    page();
    expect(text("workspace-storage-notice")).toBe(notice);
    expect(screen.queryByTestId("workspace-storage-scan")).toBeNull();
  });

  it("says the last calculation is being read, and shows a failure to read it", () => {
    show(null, { loading: true });
    const view = page();
    expect(text("workspace-storage-notice")).toBe("Reading the last calculation…");
    show(null, { error: "Request timed out" });
    view.rerender(<WorkspaceStorageSettingsPage serverId="host" />);
    expect(screen.getByRole("alert").textContent).toBe("Request timed out");
  });
});

describe("a running scan", () => {
  it("shows progress and fills sizes in as directories finish", () => {
    known(workspace("big"), workspace("slow"), workspace("other"));
    show({
      state: "scanning",
      startedAt: "2026-12-22T10:04:50.000Z",
      completedAt: null,
      entries: [entry("slow", null), entry("big", 12 * GIB), entry("other", null)],
    });
    page();
    expect(text("workspace-storage-summary")).toBe("Measuring… 1 of 3");
    expect(text("workspace-storage-scan")).toBe("Calculating…");
    expect(isDisabled("workspace-storage-scan")).toBe(true);
    expect(rowOrder()).toEqual(["big", "other", "slow"]);
    expect(text("workspace-storage-size-big")).toBe("12 GiB");
    expect(text("workspace-storage-size-slow")).toBe("Measuring…");
  });

  it("selects nothing while sizes are still reordering the list", async () => {
    known(workspace("big"), workspace("slow"));
    show({
      state: "scanning",
      startedAt: "2026-12-22T10:04:50.000Z",
      completedAt: null,
      entries: [entry("slow", null), entry("big", 12 * GIB)],
    });
    const view = page();
    for (const control of ["select-big", "select-slow", "select-all", "archive-selected"]) {
      expect(isDisabled(`workspace-storage-${control}`), control).toBe(true);
    }
    fireEvent.click(screen.getByTestId("workspace-storage-select-big"));
    expect(text("workspace-storage-archive-selected")).toBe("Archive selected (0)");

    show(complete([entry("slow", 20 * GIB), entry("big", 12 * GIB)]));
    view.rerender(<WorkspaceStorageSettingsPage serverId="host" />);
    expect(rowOrder()).toEqual(["slow", "big"]);
    expect(isDisabled("workspace-storage-select-big")).toBe(false);
  });

  it("still archives one workspace, naming it and saying its size is not known yet", async () => {
    // A scan that never ends, on a mount that stopped answering, must not block the page.
    known(workspace("big"), workspace("slow"));
    show({
      state: "scanning",
      startedAt: "2026-12-22T10:04:50.000Z",
      completedAt: null,
      entries: [entry("slow", null), entry("big", 12 * GIB)],
    });
    page();
    expect(isDisabled("workspace-storage-archive-slow")).toBe(false);
    expect(await archiveRow("slow")).toBe(
      [
        CLOSES,
        "Archiving deletes /worktrees/slow. Its size has not been measured.",
        COMMITS_STAY,
      ].join("\n\n"),
    );
    expect(asked().title).toBe('Archive "slow"?');
    await waitFor(() => expect(mocks.archiveOptimistically).toHaveBeenCalledOnce());
  });

  it("does not report a host without workspaces before the client has loaded them", () => {
    mocks.hydrated = false;
    show({
      state: "scanning",
      startedAt: "2026-12-22T10:04:50.000Z",
      completedAt: null,
      entries: [entry("big", null)],
    });
    page();
    expect(text("workspace-storage-empty")).toBe("Reading the last calculation…");
    expect(screen.queryByTestId("workspace-storage-summary")).toBeNull();
  });
});

describe("a finished scan", () => {
  it("lists workspaces by size with the total and when it was calculated", () => {
    known(
      workspace("small"),
      workspace("huge"),
      workspace("checkout", { workspaceKind: "local_checkout", name: "main" }),
      workspace("gone"),
      workspace("blocked"),
    );
    show(
      complete([
        entry("small", 1.5 * GIB),
        entry("gone", null, { status: "missing" }),
        entry("checkout", 30 * GIB, { path: "/repo", reclaimPath: null, truncated: true }),
        entry("blocked", null, { status: "failed" }),
        entry("huge", 48 * GIB),
        entry("archived-since", 9 * GIB),
      ]),
    );
    page();
    expect(rowOrder()).toEqual(["huge", "checkout", "small", "blocked", "gone"]);
    // One directory was too large to count to the end, so the total is a lower bound too.
    expect(text("workspace-storage-summary")).toBe(
      "More than 79.5 GiB in total · calculated 4m ago",
    );
    expect(screen.queryByTestId("workspace-storage-not-listed")).toBeNull();
    expect(text("workspace-storage-scan")).toBe("Recalculate");
    expect(text("workspace-storage-size-huge")).toBe("48 GiB");
    expect(text("workspace-storage-size-checkout")).toBe("More than 30 GiB");
    expect(text("workspace-storage-size-gone")).toBe("—");
    const row = (id: string) => text(`workspace-storage-row-${id}`);
    expect(row("huge")).toContain("ait · /worktrees/huge");
    expect(row("huge")).not.toContain("keeps these files");
    expect(row("checkout")).toContain("main");
    expect(row("checkout")).toContain("Archiving keeps these files on disk");
    expect(row("gone")).toContain("Folder not found");
    expect(row("blocked")).toContain("Folder could not be read");
  });

  it("says so when the host has no workspaces", () => {
    show(complete([]));
    page();
    expect(text("workspace-storage-empty")).toBe("This host has no workspaces to measure.");
    expect(screen.queryByTestId("workspace-storage-summary")).toBeNull();
    expect(screen.queryByTestId("workspace-storage-list")).toBeNull();
  });

  it("points at workspaces added since, in place of saying there are none", () => {
    known(workspace("new"));
    show(complete([]));
    page();
    expect(text("workspace-storage-not-listed")).toBe(
      "Workspaces added since this calculation: 1. Recalculate to include them.",
    );
    expect(screen.queryByTestId("workspace-storage-empty")).toBeNull();
  });

  it("waits for the client's workspaces before saying the host has none", () => {
    mocks.hydrated = false;
    show(complete([entry("big", GIB)]));
    page();
    expect(text("workspace-storage-empty")).toBe("Reading the last calculation…");
  });
});

describe("archiving one workspace", () => {
  it("says what is deleted, archives the worktree and drops its row", async () => {
    known(workspace("clean"), workspace("kept"));
    show(complete([entry("clean", 8 * GIB), entry("kept", GIB)]));
    const view = page();
    await archiveRow("clean");
    expect(asked()).toEqual({
      title: 'Archive "clean"?',
      message: [CLOSES, "Archiving deletes /worktrees/clean and frees 8 GiB.", COMMITS_STAY].join(
        "\n\n",
      ),
      confirmLabel: "Archive",
      cancelLabel: "Cancel",
      destructive: true,
    });
    await waitFor(() => expect(mocks.archiveOptimistically).toHaveBeenCalledOnce());
    expect(mocks.archiveOptimistically.mock.calls[0]?.[0].workspace).toEqual({
      serverId: "host",
      workspaceId: "clean",
    });
    view.rerender(<WorkspaceStorageSettingsPage serverId="host" />);
    expect(rowOrder()).toEqual(["kept"]);
    expect(text("workspace-storage-summary")).toContain("1 GiB in total");
  });

  it("asks once about a worktree with unsaved work and keeps it when declined", async () => {
    known(
      workspace("dirty", {
        gitRuntime: { isDirty: true, aheadOfOrigin: 2 } as WorkspaceDescriptor["gitRuntime"],
      }),
    );
    show(complete([entry("dirty", 8 * GIB, { truncated: true })]));
    mocks.confirmDialog.mockResolvedValue(false);
    page();
    expect(await archiveRow("dirty")).toBe(
      [
        CLOSES,
        "Archiving deletes /worktrees/dirty and frees more than 8 GiB.",
        "This workspace has uncommitted changes. They are deleted with the folder.",
        COMMITS_STAY,
      ].join("\n\n"),
    );
    await act(async () => {});
    expect(mocks.confirmDialog).toHaveBeenCalledOnce();
    expect(mocks.archiveOptimistically).not.toHaveBeenCalled();
    expect(rowOrder()).toEqual(["dirty"]);
  });

  it("asks again, by name, when a second press lands on the row that moved up", async () => {
    known(workspace("first"), workspace("second"));
    show(complete([entry("first", 8 * GIB), entry("second", 4 * GIB)]));
    mocks.confirmDialog.mockResolvedValueOnce(true).mockResolvedValue(false);
    const view = page();
    await archiveRow("first");
    await waitFor(() => expect(mocks.archiveOptimistically).toHaveBeenCalledOnce());
    view.rerender(<WorkspaceStorageSettingsPage serverId="host" />);
    expect(rowOrder()).toEqual(["second"]);

    await archiveRow("second", 2);
    expect(asked().title).toBe('Archive "second"?');
    await act(async () => {});
    expect(mocks.archiveOptimistically).toHaveBeenCalledOnce();
  });

  it("starts nothing else until the host has answered", async () => {
    known(workspace("first"), workspace("second"));
    show(complete([entry("first", 8 * GIB), entry("second", 4 * GIB)]));
    let finish = () => {};
    mocks.archiveOptimistically.mockImplementation(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    page();
    fireEvent.click(screen.getByTestId("workspace-storage-select-second"));
    await archiveRow("first");
    await waitFor(() => expect(mocks.archiveOptimistically).toHaveBeenCalledOnce());
    for (const control of ["archive-second", "select-second", "archive-selected", "scan"]) {
      expect(isDisabled(`workspace-storage-${control}`), control).toBe(true);
    }
    // Only the button that started an archive counts it.
    expect(text("workspace-storage-archive-selected")).toBe("Archive selected (1)");
    await act(async () => finish());
    expect(isDisabled("workspace-storage-archive-second")).toBe(false);
    expect(isDisabled("workspace-storage-archive-selected")).toBe(false);
  });

  it("says no files are deleted only for a workspace whose folder the host does not own", async () => {
    known(workspace("main", { workspaceKind: "local_checkout" }));
    show(complete([entry("main", 30 * GIB, { path: "/repo", reclaimPath: null })]));
    page();
    expect(await archiveRow("main")).toBe([CLOSES, NOTHING_FREED].join("\n\n"));
    await waitFor(() => expect(mocks.archiveOptimistically).toHaveBeenCalledOnce());
  });

  it("warns that a folder missing during the scan is deleted if it is back", async () => {
    // On a disk that was unplugged while measuring: the host deletes it whatever the scan said.
    const dirty = { isDirty: true, aheadOfOrigin: 0 } as WorkspaceDescriptor["gitRuntime"];
    known(workspace("away", { gitRuntime: dirty }));
    show(complete([entry("away", null, { status: "missing" })]));
    page();
    expect(await archiveRow("away")).toBe(
      [
        CLOSES,
        "/worktrees/away was not found when it was measured. If it is there again, archiving deletes it.",
        "This workspace has uncommitted changes. They are deleted with the folder.",
        COMMITS_STAY,
      ].join("\n\n"),
    );
  });

  it("warns that an isolated directory's changes may not be in the original", async () => {
    const isolatedDirectory = { sourceDirectory: "/work/notes" };
    known(workspace("copy", { workspaceKind: "directory", isolatedDirectory }));
    show(complete([entry("copy", 6 * GIB)]));
    page();
    expect(await archiveRow("copy")).toBe(
      [
        CLOSES,
        "Archiving deletes /worktrees/copy and frees 6 GiB.",
        "This isolated copy is removed from disk. Changes that were not applied to /work/notes are lost.",
      ].join("\n\n"),
    );
  });

  it("warns about the changes of selected isolated directories", async () => {
    const isolatedDirectory = { sourceDirectory: "/work/notes" };
    known(workspace("copy", { workspaceKind: "directory", isolatedDirectory }));
    show(complete([entry("copy", 6 * GIB)]));
    page();
    fireEvent.click(screen.getByTestId("workspace-storage-select-copy"));
    fireEvent.click(screen.getByTestId("workspace-storage-archive-selected"));
    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledOnce());
    expect(mocks.confirmDialog.mock.calls[0]?.[0].message).toContain(
      "Changes that were not applied to the original folders are lost: copy",
    );
  });

  it("names the projects of a super workspace, as the sidebar does", async () => {
    const superWorkspace = {
      members: [
        { projectId: "prj_1", name: "api" },
        { projectId: "prj_2", name: "web" },
      ],
    } as WorkspaceDescriptor["superWorkspace"];
    known(workspace("combo", { workspaceKind: "directory", superWorkspace }));
    show(complete([entry("combo", 6 * GIB)]));
    page();
    expect(await archiveRow("combo")).toBe(
      [
        CLOSES,
        "Archiving deletes /worktrees/combo and frees 6 GiB.",
        WHOLE_FOLDER,
        "The worktrees of these projects are removed from disk, together with any uncommitted changes: api, web",
        "Commits already on their branches stay in each repository.",
      ].join("\n\n"),
    );
  });

  describe("inside a super workspace folder", () => {
    const folder = "/worktrees/brave-otter";
    const inside = (id: string) =>
      entry(id, 2 * GIB, { path: `${folder}/${id}`, reclaimPath: folder });
    /** A member project's worktree, opened as a Workspace of its own. */
    const opened = (id: string, fields: Partial<WorkspaceDescriptor> = {}) =>
      workspace(id, { workspaceDirectory: `${folder}/${id}`, ...fields });
    // Only part of the folder was measured: the other member worktrees have no row.
    const deletesFolder = `Archiving deletes ${folder} and frees more than 2 GiB.`;

    it("says the last workspace takes the whole folder with it", async () => {
      // The super workspace itself was archived earlier; `web` has no Workspace of its own.
      known(opened("api"));
      show(complete([inside("api")]));
      mocks.confirmDialog.mockResolvedValueOnce(false).mockResolvedValue(true);
      page();
      expect(text("workspace-storage-row-api")).toContain(
        `In ${folder}, which is deleted when the last workspace in it is archived`,
      );
      expect(await archiveRow("api")).toBe(
        [CLOSES, deletesFolder, WHOLE_FOLDER, COMMITS_STAY].join("\n\n"),
      );
      await act(async () => {});
      expect(mocks.archiveOptimistically).not.toHaveBeenCalled();

      await archiveRow("api", 2);
      await waitFor(() => expect(mocks.archiveOptimistically).toHaveBeenCalledOnce());
    });

    it("says a repository cloned into the folder loses its commits, pushed or not", async () => {
      // Clean, with commits that were never pushed: nothing else on the page would mention them.
      const git = { isDirty: false, aheadOfOrigin: 3 } as WorkspaceDescriptor["gitRuntime"];
      known(opened("clone", { workspaceKind: "local_checkout", gitRuntime: git }));
      show(complete([inside("clone")]));
      page();
      expect(await archiveRow("clone")).toBe(
        [
          CLOSES,
          deletesFolder,
          WHOLE_FOLDER,
          "This workspace is a repository of its own, not a worktree. It is deleted with all its commits, including any that were never pushed.",
          COMMITS_STAY,
        ].join("\n\n"),
      );
    });

    it("says the same of a plain workspace opened on the folder itself", async () => {
      known(workspace("plain", { workspaceKind: "directory", workspaceDirectory: folder }));
      show(complete([entry("plain", 6 * GIB, { path: folder })]));
      page();
      expect(await archiveRow("plain")).toBe(
        [CLOSES, `Archiving deletes ${folder} and frees 6 GiB.`, WHOLE_FOLDER, COMMITS_STAY].join(
          "\n\n",
        ),
      );
    });

    // The host resolves links and has its own list: the page cannot promise the folder stays.
    const heldBy = (names: string) =>
      `${folder} stays on disk while other workspaces are in it: ${names}. Without them, archiving deletes it.`;

    it("names the workspace that keeps the folder, and what goes if it does not", async () => {
      const dirty = { isDirty: true, aheadOfOrigin: 0 } as WorkspaceDescriptor["gitRuntime"];
      known(opened("api", { gitRuntime: dirty }), opened("web"));
      show(complete([inside("api"), inside("web")]));
      page();
      expect(await archiveRow("api")).toBe(
        [
          CLOSES,
          heldBy("web"),
          "This workspace has uncommitted changes. They are deleted with the folder.",
          COMMITS_STAY,
        ].join("\n\n"),
      );
    });

    it("counts a workspace opened in the folder after the scan as keeping it", async () => {
      known(opened("api"), opened("later"));
      show(complete([inside("api")]));
      page();
      expect(await archiveRow("api")).toBe([CLOSES, heldBy("later"), COMMITS_STAY].join("\n\n"));
    });
  });

  it("reports a refusal from the host", async () => {
    known(workspace("stuck"));
    show(complete([entry("stuck", GIB)]));
    mocks.archiveOptimistically.mockRejectedValue(new Error("Workspace is busy"));
    const view = page();
    fireEvent.click(screen.getByTestId("workspace-storage-select-stuck"));
    await archiveRow("stuck");
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("Workspace is busy"));
    view.rerender(<WorkspaceStorageSettingsPage serverId="host" />);
    expect(rowOrder()).toEqual(["stuck"]);
    // An archive started from a row leaves the selection as it was.
    expect(text("workspace-storage-archive-selected")).toBe("Archive selected (1)");
  });
});

describe("archiving the selected workspaces", () => {
  function selectable() {
    known(
      workspace("a"),
      workspace("b", {
        gitRuntime: { isDirty: true, aheadOfOrigin: 0 } as WorkspaceDescriptor["gitRuntime"],
      }),
      workspace("main", { workspaceKind: "local_checkout" }),
      workspace("left"),
    );
    show(
      complete([
        entry("a", 20 * GIB),
        entry("b", 10 * GIB),
        entry("main", 30 * GIB, { path: "/repo", reclaimPath: null }),
        entry("left", GIB),
      ]),
    );
  }
  const select = (id: string) =>
    fireEvent.click(screen.getByTestId(`workspace-storage-select-${id}`));
  const checked = (id: string) =>
    screen.getByTestId(`workspace-storage-select-${id}`).getAttribute("aria-checked") === "true";

  it("has nothing to archive until a row is selected", () => {
    selectable();
    page();
    expect(text("workspace-storage-archive-selected")).toBe("Archive selected (0)");
    expect(isDisabled("workspace-storage-archive-selected")).toBe(true);
    expect(screen.queryByTestId("workspace-storage-frees")).toBeNull();
  });

  it("shows what the selection frees and archives it one request at a time", async () => {
    selectable();
    const pending: (() => void)[] = [];
    mocks.archiveOptimistically.mockImplementation(
      ({ workspace: target }) =>
        new Promise<void>((resolve) => {
          pending.push(() => {
            mocks.workspaces.delete(target.workspaceId);
            resolve();
          });
        }),
    );
    const view = page();
    select("a");
    select("b");
    select("main");
    expect(text("workspace-storage-archive-selected")).toBe("Archive selected (3)");
    // The checkout stays on disk, so only the two worktrees count.
    expect(text("workspace-storage-frees")).toBe("Frees 30 GiB");

    fireEvent.click(screen.getByTestId("workspace-storage-archive-selected"));
    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledOnce());
    expect(mocks.confirmDialog.mock.calls[0]?.[0]).toEqual({
      title: "Archive the selected workspaces?",
      message: [
        "Workspaces selected: 3. Their agents and terminals are closed.",
        "30 GiB is freed by deleting the folders Ait created for these workspaces.",
        "These workspaces have uncommitted changes, which are deleted with their folders: b",
        COMMITS_STAY,
      ].join("\n\n"),
      confirmLabel: "Archive",
      cancelLabel: "Cancel",
      destructive: true,
    });

    await waitFor(() => expect(mocks.archiveOptimistically).toHaveBeenCalledTimes(1));
    expect(text("workspace-storage-archive-selected")).toBe("Archiving 0 of 3…");
    expect(isDisabled("workspace-storage-scan")).toBe(true);
    expect(isDisabled("workspace-storage-archive-left")).toBe(true);
    await act(async () => pending[0]?.());
    await waitFor(() => expect(mocks.archiveOptimistically).toHaveBeenCalledTimes(2));
    expect(text("workspace-storage-archive-selected")).toBe("Archiving 1 of 3…");
    await act(async () => pending[1]?.());
    await waitFor(() => expect(mocks.archiveOptimistically).toHaveBeenCalledTimes(3));
    await act(async () => pending[2]?.());
    expect(
      mocks.archiveOptimistically.mock.calls.map(([input]) => input.workspace.workspaceId),
    ).toEqual(["main", "a", "b"]);

    view.rerender(<WorkspaceStorageSettingsPage serverId="host" />);
    expect(rowOrder()).toEqual(["left"]);
    expect(text("workspace-storage-archive-selected")).toBe("Archive selected (0)");
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("archives nothing when the confirmation is declined", async () => {
    selectable();
    mocks.confirmDialog.mockResolvedValue(false);
    page();
    select("a");
    fireEvent.click(screen.getByTestId("workspace-storage-archive-selected"));
    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(mocks.archiveOptimistically).not.toHaveBeenCalled();
    expect(checked("a")).toBe(true);
  });

  it("says no space is freed when only kept directories are selected", async () => {
    selectable();
    page();
    select("main");
    expect(text("workspace-storage-frees")).toBe("Frees 0 B");
    fireEvent.click(screen.getByTestId("workspace-storage-archive-selected"));
    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledOnce());
    expect(mocks.confirmDialog.mock.calls[0]?.[0].message).toBe(
      ["Workspaces selected: 1. Their agents and terminals are closed.", NOTHING_FREED].join(
        "\n\n",
      ),
    );
  });

  const bulkMessage = async () => {
    fireEvent.click(screen.getByTestId("workspace-storage-archive-selected"));
    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledOnce());
    return mocks.confirmDialog.mock.calls[0]?.[0].message as string;
  };

  it("says files are deleted when a selected worktree has no size", async () => {
    known(workspace("broken"), workspace("gone"));
    show(
      complete([
        entry("broken", null, { status: "failed" }),
        entry("gone", null, { status: "missing" }),
      ]),
    );
    page();
    // A folder the scan did not find has nothing left to delete.
    select("gone");
    expect(text("workspace-storage-frees")).toBe("Frees 0 B");
    select("broken");
    expect(text("workspace-storage-frees")).toBe("Frees space that has not been measured");
    const message = await bulkMessage();
    expect(message).toContain(
      "The folders Ait created for these workspaces are deleted. Their size has not been measured.",
    );
    expect(message).toContain(
      "These folders were not found when they were measured. Any that are there again are deleted: /worktrees/gone",
    );
    expect(message).not.toContain(NOTHING_FREED);
  });

  it("archives a workspace that owns nothing before the worktree around it", async () => {
    // Archived after the worktree, the repository inside would have kept it on disk for good.
    known(
      workspace("around"),
      workspace("inside", {
        workspaceKind: "local_checkout",
        workspaceDirectory: "/worktrees/around/vendor/lib",
      }),
    );
    show(
      complete([
        entry("around", 20 * GIB),
        entry("inside", GIB, { path: "/worktrees/around/vendor/lib", reclaimPath: null }),
      ]),
    );
    page();
    select("around");
    expect(text("workspace-storage-frees")).toBe("Frees 0 B");
    select("inside");
    expect(text("workspace-storage-frees")).toBe("Frees 20 GiB");
    expect(rowOrder()).toEqual(["around", "inside"]);
    expect(await bulkMessage()).toBe(
      [
        "Workspaces selected: 2. Their agents and terminals are closed.",
        "20 GiB is freed by deleting the folders Ait created for these workspaces.",
        `${EVERYTHING_IN_THEM}: around`,
        "These are repositories of their own, not worktrees. They are deleted with all their commits, including any that were never pushed: inside",
        COMMITS_STAY,
      ].join("\n\n"),
    );
    await waitFor(() => expect(mocks.archiveOptimistically).toHaveBeenCalledTimes(2));
    expect(
      mocks.archiveOptimistically.mock.calls.map(([input]) => input.workspace.workspaceId),
    ).toEqual(["inside", "around"]);
  });

  it("leaves the worktree alone when the workspace inside it could not be archived", async () => {
    // Archived now, the worktree would stay on disk with no workspace left to delete it.
    known(
      workspace("around"),
      workspace("inside", { workspaceDirectory: "/worktrees/around/vendor/lib" }),
      workspace("other"),
    );
    show(
      complete([
        entry("around", 20 * GIB),
        entry("inside", GIB, { path: "/worktrees/around/vendor/lib", reclaimPath: null }),
        entry("other", 2 * GIB),
      ]),
    );
    mocks.archiveOptimistically.mockImplementation(async ({ workspace: target }) => {
      if (target.workspaceId === "inside") throw new Error("Workspace is busy");
      mocks.workspaces.delete(target.workspaceId);
    });
    const view = page();
    fireEvent.click(screen.getByTestId("workspace-storage-select-all"));
    fireEvent.click(screen.getByTestId("workspace-storage-archive-selected"));
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith("Could not archive: inside, around"),
    );
    expect(
      mocks.archiveOptimistically.mock.calls.map(([input]) => input.workspace.workspaceId),
    ).toEqual(["inside", "other"]);
    view.rerender(<WorkspaceStorageSettingsPage serverId="host" />);
    expect(rowOrder()).toEqual(["around", "inside"]);
    expect(text("workspace-storage-archive-selected")).toBe("Archive selected (2)");
  });

  it("gives a lower bound when the host stopped counting a selected directory", async () => {
    known(workspace("huge"), workspace("small"));
    show(complete([entry("huge", 30 * GIB, { truncated: true }), entry("small", GIB)]));
    page();
    select("huge");
    select("small");
    expect(text("workspace-storage-frees")).toBe("Frees more than 31 GiB");
    expect(await bulkMessage()).toContain(
      "More than 31 GiB is freed by deleting the folders Ait created for these workspaces.",
    );
  });

  it("does not warn about changes in a worktree that stays on disk", async () => {
    const dirty = { isDirty: true, aheadOfOrigin: 1 } as WorkspaceDescriptor["gitRuntime"];
    // A worktree the user made with Git: the host does not own it and never deletes it.
    known(workspace("own", { gitRuntime: dirty }));
    show(complete([entry("own", 4 * GIB, { reclaimPath: null })]));
    page();
    select("own");
    expect(await bulkMessage()).toBe(
      ["Workspaces selected: 1. Their agents and terminals are closed.", NOTHING_FREED].join(
        "\n\n",
      ),
    );
  });

  it("warns about changes and commits in a repository cloned into a deleted folder", async () => {
    const dirty = { isDirty: true, aheadOfOrigin: 0 } as WorkspaceDescriptor["gitRuntime"];
    const folder = "/worktrees/brave-otter";
    // A repository cloned inside a super workspace folder keeps its commits in that folder.
    known(
      workspace("clone", {
        workspaceKind: "local_checkout",
        workspaceDirectory: `${folder}/clone`,
        gitRuntime: dirty,
      }),
      workspace("api", { workspaceDirectory: `${folder}/api` }),
    );
    show(
      complete([
        entry("clone", 2 * GIB, { path: `${folder}/clone`, reclaimPath: folder }),
        entry("api", GIB, { path: `${folder}/api`, reclaimPath: folder }),
      ]),
    );
    page();
    select("clone");
    select("api");
    // Only part of the folder was measured: the other member worktrees have no row of their own.
    expect(text("workspace-storage-frees")).toBe("Frees more than 3 GiB");
    expect(await bulkMessage()).toBe(
      [
        "Workspaces selected: 2. Their agents and terminals are closed.",
        "More than 3 GiB is freed by deleting the folders Ait created for these workspaces.",
        "These workspaces have uncommitted changes, which are deleted with their folders: clone",
        `${EVERYTHING_IN_THEM}: ${folder}`,
        "These are repositories of their own, not worktrees. They are deleted with all their commits, including any that were never pushed: clone",
        COMMITS_STAY,
      ].join("\n\n"),
    );
  });

  it("frees nothing while a workspace opened after the scan uses the directory", async () => {
    known(workspace("a"), workspace("later", { workspaceDirectory: "/worktrees/a" }));
    show(complete([entry("a", 20 * GIB)]));
    page();
    expect(text("workspace-storage-not-listed")).toContain("since this calculation: 1");
    select("a");
    expect(text("workspace-storage-frees")).toBe("Frees 0 B");
    // The page reads `later` as keeping the folder, but only the host knows: no promise is made.
    expect(await bulkMessage()).toBe(
      [
        "Workspaces selected: 1. Their agents and terminals are closed.",
        "These folders stay on disk while other workspaces are in them. Without those, archiving deletes them: /worktrees/a",
        COMMITS_STAY,
      ].join("\n\n"),
    );
  });

  it("keeps going after a refusal, names what failed and leaves it selected", async () => {
    selectable();
    mocks.archiveOptimistically.mockImplementation(async ({ workspace: target }) => {
      if (target.workspaceId === "a") throw new Error("Workspace is busy");
      mocks.workspaces.delete(target.workspaceId);
    });
    const view = page();
    select("a");
    select("left");
    fireEvent.click(screen.getByTestId("workspace-storage-archive-selected"));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("Could not archive: a"));
    expect(mocks.archiveOptimistically).toHaveBeenCalledTimes(2);
    view.rerender(<WorkspaceStorageSettingsPage serverId="host" />);
    expect(rowOrder()).toEqual(["main", "a", "b"]);
    expect(checked("a")).toBe(true);
    expect(text("workspace-storage-archive-selected")).toBe("Archive selected (1)");
  });

  it("stops before asking the host when the connection is gone", async () => {
    selectable();
    page();
    select("a");
    mocks.client = null;
    fireEvent.click(screen.getByTestId("workspace-storage-archive-selected"));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("Host is not connected"));
    expect(mocks.archiveOptimistically).not.toHaveBeenCalled();
  });

  it("selects and clears every row at once", () => {
    selectable();
    page();
    fireEvent.click(screen.getByTestId("workspace-storage-select-all"));
    expect(text("workspace-storage-archive-selected")).toBe("Archive selected (4)");
    expect(["a", "b", "main", "left"].every(checked)).toBe(true);
    select("b");
    expect(screen.getByTestId("workspace-storage-select-all").getAttribute("aria-checked")).toBe(
      "false",
    );
    fireEvent.click(screen.getByTestId("workspace-storage-select-all"));
    fireEvent.click(screen.getByTestId("workspace-storage-select-all"));
    expect(text("workspace-storage-archive-selected")).toBe("Archive selected (0)");
  });

  it("names a super workspace whose member worktrees are removed", async () => {
    const superWorkspace = {
      members: [{ projectId: "prj_1", name: "ait" }],
    } as WorkspaceDescriptor["superWorkspace"];
    known(workspace("combo", { workspaceKind: "directory", superWorkspace }));
    show(complete([entry("combo", 6 * GIB)]));
    page();
    select("combo");
    fireEvent.click(screen.getByTestId("workspace-storage-archive-selected"));
    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledOnce());
    const message = mocks.confirmDialog.mock.calls[0]?.[0].message as string;
    expect(message).toContain(`${EVERYTHING_IN_THEM}: combo`);
    expect(message).not.toContain("repositories of their own");
    expect(message).toContain(COMMITS_STAY);
  });
});

describe("shared storage card and row hints", () => {
  const pool = {
    pool: "repo-pool-1",
    physicalBytes: 2 * GIB,
    logicalBytes: 10 * GIB,
    storedBytes: 1.5 * GIB,
    reusableBytes: 0.5 * GIB,
    activeWorkspaces: 2,
    needsCompact: true,
  };

  it("shows deduplicated metrics, actions, feedback, and shared storage hints on rows", () => {
    known(workspace("wt-a"), workspace("wt-b"));
    show(
      {
        ...complete([
          entry("wt-a", 5 * GIB, { sharedPool: "repo-pool-1" }),
          entry("wt-b", 5 * GIB, { sharedPool: "repo-pool-1" }),
        ]),
        sharedPools: [pool],
      },
      {
        compactResult: [
          {
            pool: "repo-pool-1",
            freedBytes: 0.5 * GIB,
            physicalBytesBefore: 2 * GIB,
            physicalBytesAfter: 1.5 * GIB,
            busyWorkspaces: 0,
          },
        ],
        doctorResult: [{ pool: "repo-pool-1", ok: true }],
      },
    );
    page();

    expect(text("workspace-storage-shared-logical")).toBe("10 GiB");
    expect(text("workspace-storage-shared-physical")).toBe("2 GiB");
    expect(text("workspace-storage-shared-saved")).toBe("8 GiB (80%)");
    expect(text("workspace-storage-shared-reclaimable")).toBe("512 MiB");
    expect(text("workspace-storage-shared-needs-compact")).toContain("Compaction is recommended");
    expect(text("workspace-storage-shared-compact-result")).toBe(
      "Compaction complete: freed 512 MiB (2 GiB → 1.5 GiB).",
    );
    expect(text("workspace-storage-shared-doctor-result")).toBe("Health check passed.");
    expect(text("workspace-storage-shared-hint-wt-a")).toContain("Shares deduplicated storage");

    // The pool's id is internal to the host.
    expect(document.body.textContent).not.toContain("repo-pool-1");

    fireEvent.click(screen.getByTestId("workspace-storage-shared-compact"));
    expect(mocks.compact).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("workspace-storage-shared-doctor"));
    expect(mocks.doctor).toHaveBeenCalledOnce();
  });

  it("reports unhealthy doctor issues and hides maintenance buttons on older daemons", () => {
    known(workspace("wt-a"));
    show(
      {
        ...complete([entry("wt-a", 5 * GIB, { sharedPool: "repo-pool-1" })]),
        sharedPools: [pool],
      },
      {
        maintenanceSupported: false,
        doctorResult: [{ pool: "repo-pool-1", ok: false, message: "corrupt pack" }],
      },
    );
    page();

    expect(screen.queryByTestId("workspace-storage-shared-compact")).toBeNull();
    expect(screen.queryByTestId("workspace-storage-shared-doctor")).toBeNull();
    expect(text("workspace-storage-shared-doctor-result")).toBe(
      "Health check found issues: corrupt pack",
    );
  });

  it("lists each doctor message once and never the id of a failed pool", () => {
    const failed = (id: string, message?: string) => ({ pool: id, ok: false, message });
    const result = (...doctorResult: ReturnType<typeof failed>[]) => {
      show({ ...complete([]), sharedPools: [pool] }, { doctorResult });
      const { unmount } = page();
      const shown = text("workspace-storage-shared-doctor-result");
      unmount();
      return shown;
    };

    expect(
      result(
        failed("p1", "corrupt pack"),
        failed("p2", " corrupt pack "),
        failed("p3", "disk full"),
      ),
    ).toBe("Health check found issues: corrupt pack; disk full");
    expect(result(failed("p1"), failed("p2", "disk full"))).toBe(
      "Health check found issues: disk full",
    );
    expect(result(failed("p1"), failed("p2", " "))).toBe(
      "Health check found issues. See the host's log for details.",
    );
  });

  it("counts the workspaces that use shared storage", () => {
    const subtitle = (activeWorkspaces: number) => {
      show({ ...complete([]), sharedPools: [{ ...pool, activeWorkspaces }] });
      const { unmount } = page();
      const shown = text("workspace-storage-shared-card");
      unmount();
      return shown;
    };

    expect(subtitle(1)).toContain("1 workspace using deduplicated storage");
    expect(subtitle(2)).toContain("2 workspaces using deduplicated storage");
  });
});
