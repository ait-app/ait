import { getBrowserAccount, registerBrowserAccountTransport } from "../browser-account";
import { streamNativeAccountDownload } from "./native-account-download";

const dependencies = {
  account: getBrowserAccount,
  register: registerBrowserAccountTransport,
};

const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;
export async function downloadBrowserAccountFile(input: {
  hostId: string;
  center: string;
  token: string;
  fileName: string;
  mimeType: string | null;
  signal?: AbortSignal;
  maxBytes?: number;
  expectedSize?: number;
  progress(bytesWritten: number, totalBytes: number): void;
}): Promise<void> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let received = 0;
  await streamNativeAccountDownload(
    {
      ...input,
      write(bytes) {
        received += bytes.byteLength;
        if (received > (input.maxBytes ?? MAX_DOWNLOAD_BYTES))
          throw new Error("Download size limit exceeded.");
        chunks.push(
          bytes.buffer instanceof ArrayBuffer
            ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
            : Uint8Array.from(bytes),
        );
      },
    },
    dependencies,
  );
  input.signal?.throwIfAborted();
  const url = URL.createObjectURL(
    new Blob(chunks, { type: input.mimeType || "application/octet-stream" }),
  );
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = input.fileName;
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
