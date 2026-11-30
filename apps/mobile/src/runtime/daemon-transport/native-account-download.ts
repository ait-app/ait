import type { AccountSessionManager } from "@ait/client/internal/account-session";
import type { HubSession } from "@ait/client/internal/hub";
import { getNativeAccount, registerNativeAccountTransport } from "../native-account";
import { object } from "@ait/client/internal/protocol/types";

interface DownloadDependencies {
  account(): Promise<Pick<AccountSessionManager, "openHubDownload">>;
  register(close: () => void): () => void;
}

/** After `download.complete`, wait this long for the Host's `done` before finishing anyway. */
const DONE_WAIT_MS = 10_000;

/**
 * Write download frames directly to a native file without accumulating the file in JS memory.
 * The file streams over a Hub download session.
 */
export function streamNativeAccountDownload(
  input: {
    hostId: string;
    center: string;
    token: string;
    signal?: AbortSignal;
    maxBytes?: number;
    expectedSize?: number;
    write(bytes: Uint8Array): void;
    progress(bytesWritten: number, totalBytes: number): void;
  },
  deps: DownloadDependencies = {
    account: getNativeAccount,
    register: registerNativeAccountTransport,
  },
): Promise<void> {
  return new Promise((resolve, reject) => {
    let closed = false;
    let hub: HubSession | null = null;
    let stage: "headers" | "body" | "done" = "headers";
    let bytes = 0;
    let total: number | null = null;
    let lastProgress = 0;
    const cleanup: (() => void)[] = [];
    let timer = setTimeout(() => finish(new Error("Download connection timed out.")), 30_000);
    function finish(error?: Error): void {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      for (const remove of cleanup) remove();
      hub?.end(error ? "cancelled" : "closed");
      if (error) reject(error);
      else resolve();
    }
    const abort = () => finish(new Error("Download cancelled."));
    input.signal?.addEventListener("abort", abort, { once: true });
    cleanup.push(() => input.signal?.removeEventListener("abort", abort));
    if (input.signal?.aborted) {
      abort();
      return;
    }
    function receive(data: unknown, binary: boolean): void {
      if (closed) return;
      try {
        clearTimeout(timer);
        timer = setTimeout(() => finish(new Error("Download stalled.")), 30_000);
        if (binary) {
          const chunk =
            data instanceof ArrayBuffer
              ? new Uint8Array(data)
              : ArrayBuffer.isView(data)
                ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
                : null;
          if (stage !== "body" || !chunk || chunk.length > 1024 * 1024)
            throw new Error("Invalid download frame.");
          if (total !== null && bytes + chunk.length > total)
            throw new Error("File size mismatch.");
          if (bytes + chunk.length > (input.maxBytes ?? Infinity))
            throw new Error("Download size limit exceeded.");
          if (input.expectedSize !== undefined && bytes + chunk.length > input.expectedSize)
            throw new Error("File size mismatch.");
          input.write(chunk);
          // The session grants credit only for bytes already written.
          hub?.consumed(chunk.length);
          bytes += chunk.length;
          if (Date.now() - lastProgress > 200) {
            lastProgress = Date.now();
            input.progress(bytes, input.expectedSize ?? total ?? 0);
          }
          return;
        }
        if (typeof data !== "string" || data.length > 16384)
          throw new Error("Invalid download response.");
        const message = object(JSON.parse(data));
        if (stage === "headers" && message.type === "download.headers" && message.status === 200) {
          if (
            message.content_length !== null &&
            (typeof message.content_length !== "number" ||
              !Number.isSafeInteger(message.content_length) ||
              message.content_length < 0)
          ) {
            throw new Error("Invalid file size.");
          }
          total = message.content_length as number | null;
          stage = "body";
          return;
        }
        if (
          stage === "body" &&
          message.type === "download.end" &&
          message.bytes === bytes &&
          (total === null || total === bytes) &&
          (input.expectedSize === undefined || input.expectedSize === bytes)
        ) {
          input.progress(bytes, input.expectedSize ?? total ?? bytes);
          hub?.send(JSON.stringify({ type: "download.complete" }));
          // The Host acknowledges with close `done`; the file is complete either way.
          stage = "done";
          clearTimeout(timer);
          timer = setTimeout(() => finish(), DONE_WAIT_MS);
          return;
        }
        throw new Error("Invalid or incomplete download response.");
      } catch (error) {
        finish(error instanceof Error ? error : new Error("Download failed."));
      }
    }
    function attach(session: HubSession): void {
      hub = session;
      cleanup.push(
        session.onMessage(receive),
        session.onClose((event) => {
          if (closed) return;
          if (stage === "done") {
            finish();
            return;
          }
          // The Host stopped offering Hub downloads after the hosts snapshot.
          finish(
            new Error(
              (event as { hubCode?: string } | undefined)?.hubCode === "unsupported"
                ? "Update the host to download files through the online service."
                : "Download interrupted.",
            ),
          );
        }),
      );
    }
    void Promise.resolve()
      .then(async () => {
        cleanup.push(deps.register(() => finish(new Error("Download cancelled."))));
        const account = await deps.account();
        if (closed) return;
        const session = await account.openHubDownload(input.hostId, input.token, input.center);
        if (closed) session.end("cancelled");
        else attach(session);
      })
      .catch((error: unknown) =>
        finish(error instanceof Error ? error : new Error("Download failed.")),
      );
  });
}
