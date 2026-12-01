import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDesktopHost } from "@/desktop/host";
import { buildDaemonWebSocketUrl } from "@/utils/daemon-endpoints";
import type { HostProfile } from "@/types/host-connection";
import { formatEta, formatSpeed, useDownloadStore } from "./download-store";

vi.mock("@/desktop/host", () => ({ getDesktopHost: vi.fn() }));
vi.mock("expo-file-system", () => ({
  File: class {
    uri = "file:///report.txt";
    exists = false;
  },
  Paths: { cache: "file:///cache" },
}));
const legacy = vi.hoisted(() => ({
  /** The arguments of the latest resumable download, including its progress callback. */
  created: null as unknown[] | null,
  result: { uri: "file:///report.txt", status: 200 } as { uri: string; status: number } | null,
  /** Runs while the download is in flight, before it resolves. */
  during: () => {},
}));
vi.mock("expo-file-system/legacy", () => ({
  createDownloadResumable: (...args: unknown[]) => {
    legacy.created = args;
    return {
      downloadAsync: async () => {
        legacy.during();
        return legacy.result;
      },
    };
  },
}));
vi.mock("expo-sharing", () => ({ isAvailableAsync: async () => false }));
vi.mock("@/utils/daemon-endpoints", () => ({ buildDaemonWebSocketUrl: vi.fn() }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@/constants/platform", () => ({ isWeb: false }));
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));

beforeEach(() => {
  vi.resetAllMocks();
  legacy.created = null;
  legacy.result = { uri: "file:///report.txt", status: 200 };
  legacy.during = () => {};
  useDownloadStore.setState({ downloads: new Map(), activeDownloadId: null });
});
afterEach(() => vi.useRealTimers());

function fixture(activeConnectionId?: string) {
  const invoke = vi.fn(
    async (command: string, _args?: Record<string, unknown>): Promise<unknown> =>
      command === "account_download_prepare" ? "prepared-download" : undefined,
  );
  const remove = vi.fn();
  vi.mocked(getDesktopHost).mockReturnValue({ invoke, events: { on: vi.fn(() => remove) } });
  const requestFileDownloadToken = vi.fn(async () => ({
    token: `token-${Date.now()}`,
    fileName: "report.txt",
    mimeType: "text/plain",
    error: null as string | null,
  }));
  const input = {
    serverId: "server",
    scopeId: "/workspace",
    fileName: "report.txt",
    path: "report.txt",
    daemonProfile: {
      connections: [
        { id: "direct", type: "directTcp", endpoint: "remote.test:6767" },
        { id: "relay", type: "accountRelay", hostId: "host", center: "https://center.test/api" },
      ],
    } as HostProfile,
    activeConnectionId,
    requestFileDownloadToken,
  };
  return {
    invoke,
    remove,
    requestFileDownloadToken,
    start: () => useDownloadStore.getState().startDownload(input),
    result: () => [...useDownloadStore.getState().downloads.values()][0],
  };
}

describe("relay download preparation", () => {
  it("uses the active direct connection when the host also has a saved online-service connection", async () => {
    const { invoke, start, result } = fixture("direct");
    vi.mocked(buildDaemonWebSocketUrl).mockReturnValue("ws://remote.test:6767/v1/ws");
    await start();
    expect(invoke).not.toHaveBeenCalled();
    expect(buildDaemonWebSocketUrl).toHaveBeenCalledWith("remote.test:6767", { useTls: false });
    expect(result().status).toBe("complete");
  });
  it("requests a fresh token only after a save dialog lasting longer than the token lifetime", async () => {
    vi.useFakeTimers();
    const { invoke, requestFileDownloadToken, start, result, remove } = fixture();
    let confirm!: (id: string) => void;
    const selection = new Promise<string>((resolve) => {
      confirm = resolve;
    });
    invoke.mockImplementation(async (command) =>
      command === "account_download_prepare" ? selection : undefined,
    );
    const downloading = start();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(requestFileDownloadToken).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledExactlyOnceWith("account_download_prepare", {
      hostId: "host",
      center: "https://center.test/api",
      fileName: "report.txt",
      downloadId: expect.any(String),
    });

    confirm("prepared-download");
    await downloading;
    expect(requestFileDownloadToken).toHaveBeenCalledExactlyOnceWith("report.txt");
    expect(invoke).toHaveBeenCalledWith("account_download", {
      preparationId: "prepared-download",
      token: `token-${Date.now()}`,
    });
    expect(result().status).toBe("complete");
    expect(remove).toHaveBeenCalledOnce();
  });

  it("does not request a token when the save dialog is cancelled", async () => {
    const { invoke, requestFileDownloadToken, start, result } = fixture();
    invoke.mockRejectedValueOnce(new Error("Download cancelled."));
    await start();
    expect(requestFileDownloadToken).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(result()).toMatchObject({ status: "error", message: "Download cancelled." });
  });

  it("releases the preparation when requesting the token fails", async () => {
    const { invoke, requestFileDownloadToken, start, result } = fixture();
    requestFileDownloadToken.mockRejectedValueOnce(new Error("Host disconnected."));
    await start();
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      "account_download_prepare",
      "account_download_cancel",
    ]);
    expect(invoke).toHaveBeenLastCalledWith("account_download_cancel", {
      preparationId: "prepared-download",
    });
    expect(result()).toMatchObject({ status: "error", message: "Host disconnected." });
  });

  it("removes the progress listener and releases the preparation when transfer fails", async () => {
    const { invoke, start, result, remove } = fixture();
    invoke.mockImplementation(async (command) => {
      if (command === "account_download") throw new Error("Download interrupted.");
      return command === "account_download_prepare" ? "prepared-download" : undefined;
    });
    await start();
    expect(remove).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenLastCalledWith("account_download_cancel", {
      preparationId: "prepared-download",
    });
    expect(result()).toMatchObject({ status: "error", message: "Download interrupted." });
  });
});

describe("relay downloads through the desktop app", () => {
  it("rejects a preparation the desktop app did not identify", async () => {
    const { invoke, requestFileDownloadToken, start, result } = fixture();
    invoke.mockResolvedValueOnce(42);
    await start();
    expect(requestFileDownloadToken).not.toHaveBeenCalled();
    expect(result()).toMatchObject({ status: "error", message: "Invalid download preparation." });
  });

  it.each([
    [{ error: "Token denied.", token: null }, "Token denied."],
    [{ error: null, token: null }, "downloads.requestTokenFailed"],
  ])(
    "fails and releases the preparation when the token response is %o",
    async (response, message) => {
      const { invoke, requestFileDownloadToken, start, result } = fixture();
      requestFileDownloadToken.mockResolvedValueOnce({
        ...response,
        fileName: null,
        mimeType: null,
      } as never);
      await start();
      expect(invoke).toHaveBeenLastCalledWith("account_download_cancel", {
        preparationId: "prepared-download",
      });
      expect(result()).toMatchObject({ status: "error", message });
    },
  );

  it("reports progress events for this download only and tolerates a failed release", async () => {
    vi.useFakeTimers();
    const { invoke, start, result } = fixture();
    let onProgress!: (event: unknown) => void;
    vi.mocked(getDesktopHost).mockReturnValue({
      invoke,
      events: {
        on: vi.fn((_name: string, listener: (event: unknown) => void) => {
          onProgress = listener;
          return () => {};
        }),
      },
    });
    let downloadId = "";
    const progressSeen: unknown[] = [];
    invoke.mockImplementation(async (command, args) => {
      if (command === "account_download_prepare") {
        downloadId = String(args?.downloadId);
        return "prepared-download";
      }
      if (command === "account_download") {
        vi.advanceTimersByTime(2000);
        onProgress({ id: "another-download", bytesWritten: 1, totalBytes: 1 });
        onProgress({ id: downloadId, bytesWritten: 500, totalBytes: 1000 });
        progressSeen.push(result().progress);
        onProgress({ id: downloadId, bytesWritten: 0, totalBytes: 0 });
        progressSeen.push(result().progress);
      }
      if (command === "account_download_cancel") throw new Error("Already released.");
      return undefined;
    });
    await start();
    expect(progressSeen).toEqual([
      { bytesWritten: 500, totalBytes: 1000, percent: 0.5, speed: 250, eta: 2 },
      { bytesWritten: 0, totalBytes: 0, percent: 0, speed: 0, eta: 0 },
    ]);
    expect(result().status).toBe("complete");
  });
});

describe("direct host downloads", () => {
  function directFixture(endpointUrl: string, password?: string) {
    vi.mocked(getDesktopHost).mockReturnValue(null);
    vi.mocked(buildDaemonWebSocketUrl).mockReturnValue(endpointUrl);
    const requestFileDownloadToken = vi.fn(async () => ({
      token: "once" as string | null,
      fileName: "report.txt" as string | null,
      mimeType: "text/plain" as string | null,
      error: null as string | null,
    }));
    const start = (connections: HostProfile["connections"] = []) =>
      useDownloadStore.getState().startDownload({
        serverId: "server",
        scopeId: "/workspace",
        fileName: "report.txt",
        path: "report.txt",
        daemonProfile: {
          connections: [
            { id: "direct", type: "directTcp", endpoint: "remote.test:6767", password },
            ...connections,
          ],
        } as HostProfile,
        requestFileDownloadToken,
      });
    return {
      requestFileDownloadToken,
      start,
      result: () => [...useDownloadStore.getState().downloads.values()][0]!,
    };
  }

  it("downloads over https with basic credentials from the endpoint and reports progress", async () => {
    vi.useFakeTimers();
    const { start, result } = directFixture("wss://user%40example:p%3Ass@remote.test:6767/ws");
    const progressSeen: unknown[] = [];
    legacy.during = () => {
      const onProgress = legacy.created![3] as (data: {
        totalBytesWritten: number;
        totalBytesExpectedToWrite: number;
      }) => void;
      onProgress({ totalBytesWritten: 10, totalBytesExpectedToWrite: 0 });
      progressSeen.push(result().progress);
      vi.advanceTimersByTime(1000);
      onProgress({ totalBytesWritten: 300, totalBytesExpectedToWrite: 1200 });
      progressSeen.push(result().progress);
    };

    await start();

    expect(legacy.created?.slice(0, 3)).toEqual([
      "https://remote.test:6767/api/files/download?token=once",
      "file:///report.txt",
      { headers: { Authorization: `Basic ${btoa("user@example:p:ss")}` } },
    ]);
    expect(progressSeen).toEqual([
      undefined,
      { percent: 0.25, bytesWritten: 300, totalBytes: 1200, speed: 300, eta: 3 },
    ]);
    expect(result().status).toBe("complete");
  });

  it("sends a bearer token for a password-protected endpoint", async () => {
    const { start, result } = directFixture("ws://remote.test:6767/ws", "secret");
    await start();
    expect(legacy.created?.[2]).toEqual({ headers: { Authorization: "Bearer secret" } });
    expect(result().status).toBe("complete");
  });

  it("fails when the host has no reachable direct address", async () => {
    const { start, result } = directFixture("not a url");
    await start();
    expect(legacy.created).toBeNull();
    expect(result()).toMatchObject({ status: "error", message: "downloads.hostUnavailable" });
  });

  it.each([
    [{ error: "Not allowed.", token: null }, "Not allowed."],
    [{ error: null, token: null }, "downloads.requestTokenFailed"],
  ])("fails when the token response is %o", async (response, message) => {
    const { requestFileDownloadToken, start, result } = directFixture("ws://remote.test:6767/ws");
    requestFileDownloadToken.mockResolvedValueOnce({ ...response, fileName: null, mimeType: null });
    await start();
    expect(result()).toMatchObject({ status: "error", message });
  });

  it("reports a cancelled download when the downloader returns nothing", async () => {
    const { start, result } = directFixture("ws://remote.test:6767/ws");
    legacy.result = null;
    await start();
    expect(result()).toMatchObject({ status: "error", message: "downloads.cancelled" });
  });

  it("requires the desktop app for a relay-only host outside mobile", async () => {
    vi.mocked(getDesktopHost).mockReturnValue(null);
    await useDownloadStore.getState().startDownload({
      serverId: "server",
      scopeId: "/workspace",
      fileName: "report.txt",
      path: "report.txt",
      daemonProfile: {
        connections: [
          { id: "relay", type: "accountRelay", hostId: "host", center: "https://center.test" },
        ],
      } as HostProfile,
      requestFileDownloadToken: vi.fn(),
    });
    expect([...useDownloadStore.getState().downloads.values()][0]).toMatchObject({
      status: "error",
      message: "Online relay downloads require the desktop app.",
    });
  });
});

describe("download bookkeeping", () => {
  const progress = { percent: 0.5, bytesWritten: 1, totalBytes: 2, speed: 1, eta: 1 };

  it("ignores updates for unknown or finished downloads", () => {
    const store = useDownloadStore.getState();
    const before = useDownloadStore.getState().downloads;
    store.updateProgress("missing", progress);
    store.completeDownload("missing");
    store.failDownload("missing", "boom");
    expect(useDownloadStore.getState().downloads).toBe(before);

    useDownloadStore.setState({
      downloads: new Map([
        [
          "done",
          {
            id: "done",
            serverId: "s",
            scopeId: "w",
            fileName: "f",
            status: "complete",
            startedAt: 1,
          },
        ],
      ]),
    });
    store.updateProgress("done", progress);
    expect(useDownloadStore.getState().downloads.get("done")?.progress).toBeUndefined();
  });

  it("makes the most recent remaining download active after dismissing the active one", () => {
    const download = (id: string, startedAt: number) =>
      [
        id,
        { id, serverId: "s", scopeId: "w", fileName: id, status: "complete", startedAt },
      ] as const;
    useDownloadStore.setState({
      downloads: new Map([download("old", 1), download("new", 3), download("active", 2)]),
      activeDownloadId: "active",
    });

    useDownloadStore.getState().dismissDownload("old");
    expect(useDownloadStore.getState().activeDownloadId).toBe("active");
    useDownloadStore.getState().dismissDownload("active");
    expect(useDownloadStore.getState().activeDownloadId).toBe("new");
    useDownloadStore.getState().dismissDownload("new");
    expect(useDownloadStore.getState().activeDownloadId).toBeNull();
  });
});

describe("download progress formatting", () => {
  it.each([
    [0, "0 B/s"],
    [1023.4, "1023 B/s"],
    [1024, "1.0 KB/s"],
    [1536, "1.5 KB/s"],
    [1024 * 1024 - 1, "1024.0 KB/s"],
    [1024 * 1024, "1.0 MB/s"],
    [2.5 * 1024 * 1024, "2.5 MB/s"],
  ])("formats %d bytes per second as %s", (bytesPerSecond, text) => {
    expect(formatSpeed(bytesPerSecond)).toBe(text);
  });

  it.each([
    [0.4, "< 1s"],
    [1, "1s"],
    [59.4, "59s"],
    [60, "1m 0s"],
    [125, "2m 5s"],
  ])("formats %d seconds remaining as %s", (seconds, text) => {
    expect(formatEta(seconds)).toBe(text);
  });
});
