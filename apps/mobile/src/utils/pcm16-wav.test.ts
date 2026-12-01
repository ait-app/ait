import { describe, expect, it } from "vitest";
import { parsePcm16Wav } from "./pcm16-wav";

interface Chunk {
  id: string;
  bytes: Uint8Array;
}

function fmtChunk(input: { format?: number; channels: number; sampleRate: number; bits?: number }) {
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, input.format ?? 1, true);
  view.setUint16(2, input.channels, true);
  view.setUint32(4, input.sampleRate, true);
  view.setUint32(8, input.sampleRate * input.channels * 2, true);
  view.setUint16(12, input.channels * 2, true);
  view.setUint16(14, input.bits ?? 16, true);
  return { id: "fmt ", bytes };
}

function dataChunk(samples: number[]): Chunk {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, index) => view.setInt16(index * 2, sample, true));
  return { id: "data", bytes };
}

function wav(chunks: Chunk[], options: { riff?: string; wave?: string } = {}): ArrayBuffer {
  const body = chunks.reduce(
    (size, chunk) => size + 8 + chunk.bytes.length + (chunk.bytes.length % 2),
    0,
  );
  const buffer = new ArrayBuffer(12 + body);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const ascii = (offset: number, text: string) =>
    [...text].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  ascii(0, options.riff ?? "RIFF");
  view.setUint32(4, 4 + body, true);
  ascii(8, options.wave ?? "WAVE");
  let offset = 12;
  for (const chunk of chunks) {
    ascii(offset, chunk.id);
    view.setUint32(offset + 4, chunk.bytes.length, true);
    bytes.set(chunk.bytes, offset + 8);
    offset += 8 + chunk.bytes.length + (chunk.bytes.length % 2);
  }
  return buffer;
}

describe("parsePcm16Wav", () => {
  it("reads mono PCM samples and the sample rate", () => {
    const parsed = parsePcm16Wav(
      wav([fmtChunk({ channels: 1, sampleRate: 16_000 }), dataChunk([1, -2, 300, -400])]),
    );
    expect(parsed?.sampleRate).toBe(16_000);
    expect(Array.from(parsed?.samples ?? [])).toEqual([1, -2, 300, -400]);
  });

  it("downmixes interleaved stereo frames to mono", () => {
    const parsed = parsePcm16Wav(
      wav([fmtChunk({ channels: 2, sampleRate: 48_000 }), dataChunk([100, 300, -10, -21, 7, 8])]),
    );
    expect(parsed?.sampleRate).toBe(48_000);
    expect(Array.from(parsed?.samples ?? [])).toEqual([200, -15, 8]);
  });

  it("skips unknown chunks, including odd-sized ones, before the data", () => {
    const parsed = parsePcm16Wav(
      wav([
        fmtChunk({ channels: 1, sampleRate: 8_000 }),
        { id: "LIST", bytes: new Uint8Array([1, 2, 3]) },
        dataChunk([5, 6, 7, 8, 9, 10]),
      ]),
    );
    expect(Array.from(parsed?.samples ?? [])).toEqual([5, 6, 7, 8, 9, 10]);
  });

  it("rejects buffers that are not PCM16 WAV data", () => {
    const mono = fmtChunk({ channels: 1, sampleRate: 16_000 });
    const samples = dataChunk([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(parsePcm16Wav(new ArrayBuffer(10))).toBeNull();
    expect(parsePcm16Wav(wav([mono, samples], { riff: "RIFX" }))).toBeNull();
    expect(parsePcm16Wav(wav([mono, samples], { wave: "AVI " }))).toBeNull();
    expect(
      parsePcm16Wav(wav([fmtChunk({ format: 3, channels: 1, sampleRate: 16_000 }), samples])),
    ).toBeNull();
    expect(
      parsePcm16Wav(wav([fmtChunk({ channels: 1, sampleRate: 16_000, bits: 8 }), samples])),
    ).toBeNull();
    expect(
      parsePcm16Wav(
        wav([{ id: "LIST", bytes: new Uint8Array(20) }, dataChunk([1, 2, 3, 4, 5, 6])]),
      ),
    ).toBeNull();
  });

  it("rejects a chunk that claims more bytes than the buffer holds", () => {
    const buffer = wav([
      fmtChunk({ channels: 1, sampleRate: 16_000 }),
      dataChunk([1, 2, 3, 4, 5, 6]),
    ]);
    new DataView(buffer).setUint32(12 + 8 + 16 + 4, 1_000, true);
    expect(parsePcm16Wav(buffer)).toBeNull();
  });
});
