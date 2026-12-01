import { describe, expect, test } from "vitest";
import {
  collectDesktopDiagnosticSections,
  type DesktopDiagnosticSources,
} from "./desktop-diagnostic-report";

function makeSources(): DesktopDiagnosticSources {
  return {
    getSandboxDiagnostics: async () => ({ enabled: true, reason: "user namespaces available" }),
    getStatus: async () => ({
      serverId: "server-1",
      status: "running",
      listen: "127.0.0.1:6767",
      hostname: "host",
      pid: 4242,
      home: "/paseo/home",
      version: "1.2.3",
      desktopManaged: true,
      ownedByDesktop: true,
      startedAt: "2026-01-01T00:00:00.000Z",
      error: null,
    }),
    getDaemonLogs: async () => ({
      logPath: "/paseo/home/daemon.log",
      contents: "daemon line one\ndaemon line two",
    }),
    getAppLogs: async () => ({
      logPath: "/logs/Paseo/main.log",
      contents: "[login-shell-env] start\n[login-shell-env] failed",
    }),
    getUpdaterDiagnostics: async () => ({
      platform: "darwin",
      currentVersion: "0.7.0",
      targetVersion: "0.7.2",
      targetVersionError: null,
      shipItDirectory: "/cache/dev.ait.mobile.desktop.ShipIt",
      state: {
        path: "/cache/dev.ait.mobile.desktop.ShipIt/ShipItState.plist",
        exists: true,
        modifiedAt: "2026-09-04T11:22:19.000Z",
        contents: '{"launchAfterInstallation":true}',
        error: null,
      },
      stdout: {
        path: "/cache/dev.ait.mobile.desktop.ShipIt/ShipIt_stdout.log",
        exists: false,
        modifiedAt: null,
        contents: "",
        error: null,
      },
      stderr: {
        path: "/cache/dev.ait.mobile.desktop.ShipIt/ShipIt_stderr.log",
        exists: true,
        modifiedAt: "2026-09-01T08:39:20.000Z",
        contents: "Installation completed successfully",
        error: null,
      },
    }),
  };
}

describe("desktop diagnostic report", () => {
  test("starts desktop diagnostic requests together", async () => {
    const calls: string[] = [];
    let releaseAppLogs: () => void = () => {};
    const appLogGate = new Promise<void>((resolve) => {
      releaseAppLogs = resolve;
    });
    const sources: DesktopDiagnosticSources = {
      ...makeSources(),
      getStatus: async () => {
        calls.push("status");
        return makeSources().getStatus();
      },
      getDaemonLogs: async () => {
        calls.push("daemonLogs");
        return makeSources().getDaemonLogs();
      },
      getAppLogs: async () => {
        calls.push("appLogs");
        await appLogGate;
        return makeSources().getAppLogs();
      },
      getUpdaterDiagnostics: async () => {
        calls.push("updater");
        return makeSources().getUpdaterDiagnostics();
      },
    };

    const resultPromise = collectDesktopDiagnosticSections(sources);

    expect(calls).toEqual(["status", "daemonLogs", "appLogs", "updater"]);
    releaseAppLogs();
    await expect(resultPromise).resolves.toMatchObject({ status: "done" });
  });

  test("includes target version lookup errors", async () => {
    const sources: DesktopDiagnosticSources = {
      ...makeSources(),
      getUpdaterDiagnostics: async () => ({
        ...(await makeSources().getUpdaterDiagnostics()),
        targetVersion: null,
        targetVersionError: "plutil failed",
      }),
    };

    const result = await collectDesktopDiagnosticSections(sources);
    expect(result.sections.join("\n\n")).toContain("Target version error: plutil failed");
  });

  test("includes the Electron main-process log after the daemon log", async () => {
    const result = await collectDesktopDiagnosticSections(makeSources());
    const report = result.sections.join("\n\n");

    expect(result.status).toBe("done");
    expect(report).toContain("  Log path: /paseo/home/daemon.log");
    expect(report).toContain("  App log path: /logs/Paseo/main.log");
    expect(report).toContain("Desktop daemon log tail\n  daemon line one\n  daemon line two");
    expect(report).toContain(
      "Desktop app log tail\n  [login-shell-env] start\n  [login-shell-env] failed",
    );
    expect(report.indexOf("Desktop app log tail")).toBeGreaterThan(
      report.indexOf("Desktop daemon log tail"),
    );
    expect(report).toContain("Desktop updater\n  Platform: darwin");
    expect(report).toContain("  Current version: 0.7.0");
    expect(report).toContain("  Target version: 0.7.2");
    expect(report).toContain("ShipItState.plist");
    expect(report).toContain('{"launchAfterInstallation":true}');
    expect(report).toContain("ShipIt stdout log tail");
    expect(report).toContain("  File not found");
    expect(report).toContain("Installation completed successfully");
  });

  test("keeps daemon diagnostics when the Electron app log fails", async () => {
    const sources = {
      ...makeSources(),
      getAppLogs: async () => {
        throw new Error("app log unavailable");
      },
    };

    const result = await collectDesktopDiagnosticSections(sources);
    const report = result.sections.join("\n\n");

    expect(result.status).toBe("failed");
    expect(report).toContain("Desktop daemon log tail\n  daemon line one\n  daemon line two");
    expect(report).toContain("Desktop app log tail\n  Error: app log unavailable");
  });
});

test("reports sandbox degradation and its reason even if daemon diagnostics fail", async () => {
  const result = await collectDesktopDiagnosticSections({
    ...makeSources(),
    getStatus: async () => {
      throw new Error("daemon unavailable");
    },
    getSandboxDiagnostics: async () => ({
      enabled: false,
      reason: "user namespaces unavailable; no usable SUID helper",
    }),
  });
  expect(result.sections.join("\n")).toContain(
    "Chromium sandbox\n  State: Disabled\n  Reason: user namespaces unavailable; no usable SUID helper",
  );
  expect(result.status).toBe("failed");
});

describe("desktop diagnostic failures and missing files", () => {
  test("marks the report failed and names each source that could not be read", async () => {
    const sources: DesktopDiagnosticSources = {
      ...makeSources(),
      getSandboxDiagnostics: async () => {
        throw new Error("sandbox probe failed");
      },
      getUpdaterDiagnostics: async () => {
        throw new Error("updater unreadable");
      },
    };

    const result = await collectDesktopDiagnosticSections(sources);

    expect(result.status).toBe("failed");
    const report = result.sections.join("\n");
    expect(report).toContain("sandbox probe failed");
    expect(report).toContain("updater unreadable");
    expect(report).toContain("Desktop daemon log tail");
  });

  test("describes missing, unreadable and empty ShipIt files", async () => {
    const base = await makeSources().getUpdaterDiagnostics();
    const sources: DesktopDiagnosticSources = {
      ...makeSources(),
      getUpdaterDiagnostics: async () => ({
        ...base,
        targetVersion: null,
        targetVersionError: "feed unreachable",
        shipItDirectory: null,
        state: null,
        stdout: { path: "", exists: true, modifiedAt: null, contents: "", error: null },
        stderr: {
          path: "/x/err.log",
          exists: true,
          modifiedAt: null,
          contents: "",
          error: "EACCES",
        },
      }),
    };

    const report = (await collectDesktopDiagnosticSections(sources)).sections.join("\n");

    expect(report).toContain("Target version error: feed unreachable");
    expect(report).toMatch(/ShipItState\.plist[\s\S]*Status: unavailable/);
    expect(report).toMatch(/ShipIt stdout log tail[\s\S]*Path: unknown[\s\S]*No contents found/);
    expect(report).toMatch(/ShipIt stderr log tail[\s\S]*Error: EACCES/);
  });

  test("reports only the summary for updaters outside macOS", async () => {
    const base = await makeSources().getUpdaterDiagnostics();
    const sources: DesktopDiagnosticSources = {
      ...makeSources(),
      getUpdaterDiagnostics: async () => ({ ...base, platform: "win32" }),
    };
    const report = (await collectDesktopDiagnosticSections(sources)).sections.join("\n");
    expect(report).toContain("Platform: win32");
    expect(report).not.toContain("ShipItState.plist");
  });
});
