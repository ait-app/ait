import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HUB_MAX_PAYLOAD } from "./frame.js";
import { HubInflateError, hubInflateSupported, inflateHubPayload } from "./inflate.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The joint contract's shared vector (§7): plaintext and its raw DEFLATE stream. */
const VECTOR_TEXT = `{"type":"response","request_id":"vector","result":{"text":"${"ait hub deflate ".repeat(100)}"}}`;
const VECTOR = Uint8Array.from(
  atob(
    "7cjBDYAgEETRVsicrYBmDMoaSYgguxgNoXeJFVjAnmbeb5AnEywKcU4HE6Zxz0osc/CjX7RKKl/lGgW2QegeCxfE7HUxnrbohIxarVar1X+M3l8=",
  ),
  (c) => c.charCodeAt(0),
);

function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/**
 * A `DecompressionStream` like older engines': it stops at the end of the stream and ignores
 * the bytes after it (zlib's one-shot inflate does), but fails on a truncated stream.
 */
class LenientDecompressionStream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;

  constructor(format: string) {
    if (format !== "deflate-raw") throw new TypeError("Unsupported format.");
    const chunks: Uint8Array[] = [];
    let output!: ReadableStreamDefaultController<Uint8Array>;
    this.readable = new ReadableStream({ start: (controller) => void (output = controller) });
    this.writable = new WritableStream({
      write: (chunk) => void chunks.push(chunk),
      close: () => {
        try {
          output.enqueue(new Uint8Array(inflateRawSync(concat(...chunks))));
          output.close();
        } catch (error) {
          output.error(new TypeError(String(error)));
        }
      },
    });
  }
}

describe("hub payload inflation", () => {
  it("inflates the shared vector", async () => {
    expect(VECTOR.byteLength).toBe(83);
    const output = await inflateHubPayload(VECTOR, HUB_MAX_PAYLOAD);
    expect(output.byteLength).toBe(1662);
    expect(createHash("sha256").update(output).digest("hex")).toBe(
      "5c44b17fb7ab05289195495d16abf41106d0feb93a93fe802f5094cc1fe7180c",
    );
    expect(text(output)).toBe(VECTOR_TEXT);
  });

  it("rejects corrupt and truncated streams and bytes after the end", async () => {
    const cases = [
      new Uint8Array([0xff, 0xff, 0xff]),
      new Uint8Array(),
      VECTOR.subarray(0, -1),
      concat(VECTOR, new Uint8Array([0])),
      concat(VECTOR, VECTOR),
    ];
    for (const input of cases)
      await expect(inflateHubPayload(input, HUB_MAX_PAYLOAD)).rejects.toBeInstanceOf(
        HubInflateError,
      );
  });

  it("allows output up to the limit and rejects one byte more", async () => {
    const exact = deflateRawSync(new Uint8Array(HUB_MAX_PAYLOAD).fill(97));
    expect((await inflateHubPayload(exact, HUB_MAX_PAYLOAD)).byteLength).toBe(HUB_MAX_PAYLOAD);
    const over = deflateRawSync(new Uint8Array(HUB_MAX_PAYLOAD + 1).fill(97));
    await expect(inflateHubPayload(over, HUB_MAX_PAYLOAD)).rejects.toThrow("size limit");
  });

  it("stops reading a stream that never ends once it passes the limit", async () => {
    let cancelled = false;
    class EndlessDecompressionStream {
      readonly writable = new WritableStream<Uint8Array>();
      readonly readable = new ReadableStream<Uint8Array>({
        pull: (controller) => controller.enqueue(new Uint8Array(64 * 1024)),
        cancel: () => void (cancelled = true),
      });
    }
    vi.stubGlobal("DecompressionStream", EndlessDecompressionStream);
    await expect(inflateHubPayload(VECTOR, HUB_MAX_PAYLOAD)).rejects.toThrow("size limit");
    expect(cancelled).toBe(true);
  });

  it("detects bytes after the end on runtimes that ignore them", async () => {
    vi.stubGlobal("DecompressionStream", LenientDecompressionStream);
    expect(text(await inflateHubPayload(VECTOR, HUB_MAX_PAYLOAD))).toBe(VECTOR_TEXT);
    const stored = new Uint8Array([0x01, 0x03, 0x00, 0xfc, 0xff, 0x61, 0x62, 0x63]);
    expect(text(await inflateHubPayload(stored, HUB_MAX_PAYLOAD))).toBe("abc");
    for (const trailing of [new Uint8Array([0]), new Uint8Array([1, 2, 3]), VECTOR])
      await expect(inflateHubPayload(concat(VECTOR, trailing), HUB_MAX_PAYLOAD)).rejects.toThrow(
        "follow",
      );
    await expect(inflateHubPayload(VECTOR.subarray(0, -1), HUB_MAX_PAYLOAD)).rejects.toThrow(
      "Invalid",
    );
  });

  it("is supported only where DecompressionStream accepts deflate-raw", () => {
    expect(hubInflateSupported()).toBe(true);
    vi.stubGlobal("DecompressionStream", undefined);
    expect(hubInflateSupported()).toBe(false);
    class GzipOnly {
      constructor(format: string) {
        if (format !== "gzip") throw new TypeError("Unsupported format.");
      }
    }
    vi.stubGlobal("DecompressionStream", GzipOnly);
    expect(hubInflateSupported()).toBe(false);
  });
});
