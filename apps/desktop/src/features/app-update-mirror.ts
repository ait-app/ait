import { CancellationError } from "builder-util-runtime";
import { MacUpdater, type AppUpdater, type ResolvedUpdateFileInfo } from "electron-updater";
import type { DownloadUpdateOptions } from "electron-updater/out/AppUpdater.js";

const UPDATE_SERVER_ORIGIN = "https://aitapp.cn";
const UPDATE_FILE_ROUTE = /^\/api\/v1\/updates\/macos\/files\/(v[\w.+-]+)\/([\w.+-]+)$/;
const COS_ORIGIN = "https://download.aitapp.cn";

interface MirrorLogSink {
  warn(message: string): void;
}

/**
 * The COS object behind an AIT Server update file route. The server redirects that route to
 * GitHub or COS by region; COS holds every published version under the same tag and file name.
 */
export function cosMirrorUrl(url: URL): URL | null {
  const match = url.origin === UPDATE_SERVER_ORIGIN ? UPDATE_FILE_ROUTE.exec(url.pathname) : null;
  return match ? new URL(`${COS_ORIGIN}/${match[1]}/${match[2]}`) : null;
}

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Runs a download and, when it fails, once more with the files read directly from COS.
 * The update manifest and its checksums stay the same, so the mirror cannot change what installs.
 */
export async function downloadWithCosFallback<Result>(
  options: DownloadUpdateOptions,
  download: (options: DownloadUpdateOptions) => Promise<Result>,
  logger: MirrorLogSink,
): Promise<Result> {
  try {
    return await download(options);
  } catch (error) {
    if (error instanceof CancellationError || options.cancellationToken.cancelled) throw error;
    const { info, provider } = options.updateInfoAndProvider;
    const routed: ResolvedUpdateFileInfo[] = provider.resolveFiles(info);
    const mirrored = routed.map((file) => ({ ...file, url: cosMirrorUrl(file.url) ?? file.url }));
    if (mirrored.every((file, index) => file.url === routed[index].url)) throw error;
    logger.warn(
      `[auto-updater] download failed (${describeError(error)}); retrying from the COS mirror`,
    );
    // Blockmap addresses derive from the file address, so differential downloads follow along.
    const mirror: typeof provider = Object.create(provider, {
      resolveFiles: { value: () => mirrored },
    });
    try {
      return await download({ ...options, updateInfoAndProvider: { info, provider: mirror } });
    } catch (mirrorError) {
      if (mirrorError instanceof CancellationError) throw mirrorError;
      logger.warn(`[auto-updater] COS mirror download failed (${describeError(mirrorError)})`);
      // The routed source is the one users and logs know; report its failure.
      throw error;
    }
  }
}

export function createCosFallbackMacUpdater(): AppUpdater {
  // Declared on demand: other platforms load this module without the macOS updater.
  class CosFallbackMacUpdater extends MacUpdater {
    protected override doDownloadUpdate(options: DownloadUpdateOptions): Promise<string[]> {
      return downloadWithCosFallback(
        options,
        (attempt) => super.doDownloadUpdate(attempt),
        this._logger,
      );
    }
  }
  return new CosFallbackMacUpdater();
}
