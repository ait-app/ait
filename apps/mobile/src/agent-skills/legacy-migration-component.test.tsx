// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LegacyAgentSkillsMigration } from "./legacy-migration";

const mocks = vi.hoisted(() => ({
  useDesktopDaemon: true,
  sessions: {} as Record<string, { serverInfo?: { desktopManaged?: boolean } }>,
  daemonStatus: vi.fn(),
  readLegacy: vi.fn(),
  deleteLegacy: vi.fn(),
  snapshots: {} as Record<string, { client: unknown } | undefined>,
  importSelection: vi.fn(),
}));

vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  shouldUseDesktopDaemon: () => mocks.useDesktopDaemon,
  getDesktopDaemonStatus: mocks.daemonStatus,
  readLegacySkillSelection: mocks.readLegacy,
  deleteLegacySkillSelection: mocks.deleteLegacy,
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getSnapshot: (serverId: string) => mocks.snapshots[serverId] }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) => select({ sessions: mocks.sessions }),
}));

const selection = { mode: "custom" as const, skills: ["ait-loop"] };

beforeEach(() => {
  mocks.useDesktopDaemon = true;
  mocks.sessions = { local: { serverInfo: { desktopManaged: true } } };
  mocks.daemonStatus
    .mockReset()
    .mockResolvedValue({ status: "running", desktopManaged: true, serverId: "local" });
  mocks.readLegacy.mockReset().mockResolvedValue(selection);
  mocks.deleteLegacy.mockReset().mockResolvedValue(undefined);
  mocks.importSelection.mockReset().mockResolvedValue(undefined);
  mocks.snapshots = {
    local: { client: { importLegacyAgentSkillsSelection: mocks.importSelection } },
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("LegacyAgentSkillsMigration", () => {
  it("hands the legacy selection to the managed daemon once it is connected, then deletes it", async () => {
    const view = render(<LegacyAgentSkillsMigration />);

    await vi.waitFor(() => expect(mocks.deleteLegacy).toHaveBeenCalledTimes(1));
    expect(mocks.importSelection).toHaveBeenCalledWith(selection);
    expect(view.container.innerHTML).toBe("");

    // The same set of managed hosts does not start a second migration.
    view.rerender(<LegacyAgentSkillsMigration />);
    expect(mocks.daemonStatus).toHaveBeenCalledTimes(1);
  });

  it("tries again when another managed host connects", async () => {
    mocks.readLegacy.mockResolvedValue(null);
    const view = render(<LegacyAgentSkillsMigration />);
    await vi.waitFor(() => expect(mocks.readLegacy).toHaveBeenCalledTimes(1));

    mocks.sessions = { ...mocks.sessions, second: { serverInfo: { desktopManaged: true } } };
    view.rerender(<LegacyAgentSkillsMigration />);

    await vi.waitFor(() => expect(mocks.readLegacy).toHaveBeenCalledTimes(2));
    expect(mocks.importSelection).not.toHaveBeenCalled();
    expect(mocks.deleteLegacy).not.toHaveBeenCalled();
  });

  it.each([
    ["outside the desktop app", () => (mocks.useDesktopDaemon = false)],
    ["before a managed host is connected", () => (mocks.sessions = { remote: { serverInfo: {} } })],
  ])("does not look at the daemon %s", (_name, arrange) => {
    arrange();
    render(<LegacyAgentSkillsMigration />);

    expect(mocks.daemonStatus).not.toHaveBeenCalled();
  });

  it.each([
    ["is stopped", { status: "stopped", desktopManaged: true, serverId: "local" }],
    ["is not managed by the app", { status: "running", desktopManaged: false, serverId: "local" }],
    ["has no client yet", { status: "running", desktopManaged: true, serverId: "unknown" }],
  ])("leaves the legacy file alone while the daemon %s", async (_name, status) => {
    mocks.daemonStatus.mockResolvedValue(status);
    render(<LegacyAgentSkillsMigration />);

    await vi.waitFor(() => expect(mocks.daemonStatus).toHaveBeenCalledTimes(1));
    await mocks.daemonStatus.mock.results[0]?.value;
    expect(mocks.readLegacy).not.toHaveBeenCalled();
    expect(mocks.deleteLegacy).not.toHaveBeenCalled();
  });

  it("logs a failed import and keeps the legacy file for the next attempt", async () => {
    const failure = new Error("daemon rejected the selection");
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.importSelection.mockRejectedValue(failure);
    render(<LegacyAgentSkillsMigration />);

    await vi.waitFor(() =>
      expect(logged).toHaveBeenCalledWith(
        "[Agent skills] Legacy selection migration failed; will retry",
        failure,
      ),
    );
    expect(mocks.deleteLegacy).not.toHaveBeenCalled();
  });
});
