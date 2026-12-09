/**
 * Raw DEFLATE decompression for the `deflate` feature: a session frame with `z` carries one
 * complete raw DEFLATE stream (RFC 1951) as its payload. Uses the runtime's
 * `DecompressionStream("deflate-raw")`; runtimes without it (Hermes) do not enable the feature.
 */

/** A compressed payload is corrupt, has bytes after its stream, or inflates beyond the limit. */
export class HubInflateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HubInflateError";
  }
}

type DecompressionStreamClass = new (format: "deflate-raw") => DecompressionStream;

let checked: { Stream: unknown; supported: boolean } | null = null;

/**
 * The global `DecompressionStream` when it supports `deflate-raw`. Read at every call, so a
 * runtime that lacks it is seen as it is now; the format check runs once per implementation.
 */
function decompressionStream(): DecompressionStreamClass | null {
  const Stream = (globalThis as { DecompressionStream?: unknown }).DecompressionStream;
  if (typeof Stream !== "function") return null;
  if (checked?.Stream !== Stream) {
    let supported = true;
    try {
      // Older engines have DecompressionStream without the `deflate-raw` format and throw here.
      new (Stream as DecompressionStreamClass)("deflate-raw");
    } catch {
      supported = false;
    }
    checked = { Stream, supported };
  }
  return checked.supported ? (Stream as DecompressionStreamClass) : null;
}

/** The runtime can inflate raw DEFLATE streams: browsers, Electron and Node can; Hermes cannot. */
export function hubInflateSupported(): boolean {
  return decompressionStream() !== null;
}

/**
 * Inflate `input` into at most `limit` bytes. Counts while reading and cancels the stream as soon
 * as the output passes the limit, so a small payload cannot inflate into an unbounded buffer.
 */
async function drain(
  Stream: DecompressionStreamClass,
  input: Uint8Array,
  limit: number,
): Promise<Uint8Array> {
  const stream = new Stream("deflate-raw");
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  // The reader reports every failure; the writer's own promises must not go unhandled.
  writer.write(input as Uint8Array<ArrayBuffer>).catch(() => undefined);
  writer.close().catch(() => undefined);
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    let result: ReadableStreamReadResult<Uint8Array>;
    try {
      result = await reader.read();
    } catch {
      throw new HubInflateError("Invalid compressed hub payload.");
    }
    if (result.done) break;
    length += result.value.byteLength;
    if (length > limit) {
      reader.cancel().catch(() => undefined);
      throw new HubInflateError("Compressed hub payload exceeds the size limit.");
    }
    chunks.push(result.value);
  }
  if (chunks.length === 1) return chunks[0];
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

/** An empty final block with fixed Huffman codes, then one byte after the end of the stream. */
const TRAILING_PROBE = new Uint8Array([0x03, 0x00, 0x00]);
let probe: { Stream: DecompressionStreamClass; strict: Promise<boolean> } | null = null;

/**
 * Whether this runtime's streams fail on bytes after the end of the compressed stream, as the
 * Compression Streams standard requires. Older engines stop at the end and ignore the rest.
 * Probed once per implementation.
 */
function rejectsTrailing(Stream: DecompressionStreamClass): Promise<boolean> {
  if (probe?.Stream !== Stream)
    probe = {
      Stream,
      strict: drain(Stream, TRAILING_PROBE, 0).then(
        () => false,
        () => true,
      ),
    };
  return probe.strict;
}

/**
 * Inflate one `z` payload into at most `limit` bytes. Rejects with `HubInflateError` when the
 * stream is corrupt or truncated, has bytes after its end, or inflates beyond `limit`.
 */
export async function inflateHubPayload(input: Uint8Array, limit: number): Promise<Uint8Array> {
  const Stream = decompressionStream();
  if (!Stream) throw new HubInflateError("This runtime cannot inflate hub payloads.");
  const output = await drain(Stream, input, limit);
  if (await rejectsTrailing(Stream)) return output;
  // On a runtime that ignores trailing bytes: a stream that ends in the last byte of the payload
  // cannot be complete without that byte, so one that still inflates without it ended earlier.
  const shorter = await drain(Stream, input.subarray(0, -1), limit).then(
    () => true,
    () => false,
  );
  if (shorter) throw new HubInflateError("Bytes follow the compressed hub payload.");
  return output;
}
