import { CancellationError, CancellationToken, type UpdateInfo } from "builder-util-runtime";
import { describe, expect, it, vi } from "vitest";

const { macUpdater } = vi.hoisted(() => ({
  macUpdater: {
    attempts: [] as unknown[],
    download: (_options: unknown): Promise<string[]> => Promise.resolve([]),
    warnings: [] as string[],
  },
}));

vi.mock("electron-updater", () => ({
  MacUpdater: class {
    _logger = { warn: (message: string) => macUpdater.warnings.push(message) };
    doDownloadUpdate(options: unknown): Promise<string[]> {
      macUpdater.attempts.push(options);
      return macUpdater.download(options);
    }
  },
}));

import {
  cosMirrorUrl,
  createCosFallbackMacUpdater,
  downloadWithCosFallback,
} from "./app-update-mirror";

type DownloadOptions = Parameters<typeof downloadWithCosFallback>[0];

const feed = "https://aitapp.cn/api/v1/updates/macos/";
const zip = "Ait-0.3.3-macos-arm64.zip";
const info = {
  version: "0.3.3",
  files: [{ url: `files/v0.3.3/${zip}`, sha512: "zip-digest" }],
} as unknown as UpdateInfo;

function downloadOptions(base = feed): DownloadOptions {
  const provider = {
    isUseMultipleRangeRequest: false,
    resolveFiles: (update: UpdateInfo) =>
      update.files.map((file) => ({ url: new URL(file.url, base), info: file })),
    blockmaps(url: URL) {
      return `${url.href}.blockmap`;
    },
  };
  return {
    updateInfoAndProvider: { info, provider },
    requestHeaders: {},
    cancellationToken: new CancellationToken(),
  } as unknown as DownloadOptions;
}

const resolved = (options: DownloadOptions) =>
  options.updateInfoAndProvider.provider
    .resolveFiles(options.updateInfoAndProvider.info)
    .map((file) => file.url.href);

describe("cosMirrorUrl", () => {
  it("maps the server's update file route to the same tag and file on COS", () => {
    expect(cosMirrorUrl(new URL(`${feed}files/v0.3.3/${zip}`))?.href).toBe(
      `https://download.aitapp.cn/v0.3.3/${zip}`,
    );
    expect(cosMirrorUrl(new URL(`${feed}files/v0.3.2/${zip}.blockmap?noCache=1`))?.href).toBe(
      `https://download.aitapp.cn/v0.3.2/${zip}.blockmap`,
    );
  });

  it("leaves every other address without a mirror", () => {
    for (const url of [
      `${feed}beta-mac.yml`,
      `${feed}files/v0.3.3/nested/${zip}`,
      `${feed}files/0.3.3/${zip}`,
      `https://example.com/api/v1/updates/macos/files/v0.3.3/${zip}`,
      `https://github.com/ait-app/ait/releases/download/v0.3.3/${zip}`,
    ])
      expect(cosMirrorUrl(new URL(url))).toBeNull();
  });
});

describe("downloadWithCosFallback", () => {
  it("keeps a successful routed download on its only attempt", async () => {
    const download = vi.fn(async () => ["update.zip"]);
    const warn = vi.fn();
    await expect(downloadWithCosFallback(downloadOptions(), download, { warn })).resolves.toEqual([
      "update.zip",
    ]);
    expect(download).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("retries a failed download from COS with the same manifest and provider behavior", async () => {
    const options = downloadOptions();
    const seen: string[][] = [];
    const download = vi.fn(async (attempt: DownloadOptions) => {
      seen.push(resolved(attempt));
      if (seen.length === 1) throw new Error("404 from GitHub");
      const provider = attempt.updateInfoAndProvider.provider as unknown as {
        isUseMultipleRangeRequest: boolean;
        blockmaps(url: URL): string;
      };
      expect(attempt.updateInfoAndProvider.info).toBe(info);
      expect(attempt.cancellationToken).toBe(options.cancellationToken);
      expect(provider.isUseMultipleRangeRequest).toBe(false);
      expect(provider.blockmaps(new URL(seen[1][0]))).toBe(
        `https://download.aitapp.cn/v0.3.3/${zip}.blockmap`,
      );
      return ["update.zip"];
    });
    const warn = vi.fn();
    await expect(downloadWithCosFallback(options, download, { warn })).resolves.toEqual([
      "update.zip",
    ]);
    expect(seen).toEqual([
      [`${feed}files/v0.3.3/${zip}`],
      [`https://download.aitapp.cn/v0.3.3/${zip}`],
    ]);
    // The routed provider is untouched for the next check.
    expect(resolved(options)).toEqual([`${feed}files/v0.3.3/${zip}`]);
    expect(warn).toHaveBeenCalledWith(
      "[auto-updater] download failed (404 from GitHub); retrying from the COS mirror",
    );
  });

  it("reports the routed failure when the mirror fails too", async () => {
    const routed = new Error("404 from GitHub");
    const download = vi
      .fn<(options: DownloadOptions) => Promise<string[]>>()
      .mockRejectedValueOnce(routed)
      .mockRejectedValueOnce(new Error("COS unreachable"));
    const warn = vi.fn();
    await expect(downloadWithCosFallback(downloadOptions(), download, { warn })).rejects.toBe(
      routed,
    );
    expect(download).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenLastCalledWith(
      "[auto-updater] COS mirror download failed (COS unreachable)",
    );
  });

  it("does not retry a cancelled download or one that has no mirror", async () => {
    const cancelled = new CancellationError();
    const first = vi.fn(async () => Promise.reject(cancelled));
    await expect(downloadWithCosFallback(downloadOptions(), first, { warn: vi.fn() })).rejects.toBe(
      cancelled,
    );
    expect(first).toHaveBeenCalledTimes(1);

    const stopped = downloadOptions();
    const failed = new Error("socket closed");
    const second = vi.fn(async () => {
      stopped.cancellationToken.cancel();
      throw failed;
    });
    await expect(downloadWithCosFallback(stopped, second, { warn: vi.fn() })).rejects.toBe(failed);
    expect(second).toHaveBeenCalledTimes(1);

    const github = downloadOptions("https://github.com/ait-app/ait/releases/download/v0.3.3/");
    const third = vi.fn(async () => Promise.reject(failed));
    await expect(downloadWithCosFallback(github, third, { warn: vi.fn() })).rejects.toBe(failed);
    expect(third).toHaveBeenCalledTimes(1);
  });

  it("lets a cancellation during the mirror attempt end the download quietly", async () => {
    const cancelled = new CancellationError();
    const download = vi
      .fn<(options: DownloadOptions) => Promise<string[]>>()
      .mockRejectedValueOnce(new Error("404 from GitHub"))
      .mockRejectedValueOnce(cancelled);
    await expect(
      downloadWithCosFallback(downloadOptions(), download, { warn: vi.fn() }),
    ).rejects.toBe(cancelled);
  });
});

describe("createCosFallbackMacUpdater", () => {
  it("wraps the macOS updater's download in the COS fallback", async () => {
    macUpdater.download = async (attempt) => {
      if (macUpdater.attempts.length === 1) throw new Error("404 from GitHub");
      return resolved(attempt as DownloadOptions);
    };
    const updater = createCosFallbackMacUpdater() as unknown as {
      doDownloadUpdate(options: DownloadOptions): Promise<string[]>;
    };
    await expect(updater.doDownloadUpdate(downloadOptions())).resolves.toEqual([
      `https://download.aitapp.cn/v0.3.3/${zip}`,
    ]);
    expect(macUpdater.attempts).toHaveLength(2);
    expect(macUpdater.warnings).toEqual([
      "[auto-updater] download failed (404 from GitHub); retrying from the COS mirror",
    ]);
  });
});
