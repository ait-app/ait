/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSendImage } from "./image-send-codec.web";

class FakeImage {
  static last: FakeImage | null = null;
  static decodeFails = false;
  src = "";
  naturalWidth = 4000;
  naturalHeight = 3000;
  constructor() {
    FakeImage.last = this;
  }
  async decode(): Promise<void> {
    if (FakeImage.decodeFails) throw new Error("EncodingError");
  }
}

interface CanvasDouble {
  context: null | {
    imageSmoothingEnabled: boolean;
    imageSmoothingQuality: string;
    drawImage: ReturnType<typeof vi.fn>;
  };
  blob: Blob | null;
  canvases: HTMLCanvasElement[];
  toBlobArgs: unknown[][];
}

let canvas: CanvasDouble;

beforeEach(() => {
  FakeImage.last = null;
  FakeImage.decodeFails = false;
  vi.stubGlobal("Image", FakeImage);
  canvas = {
    context: { imageSmoothingEnabled: false, imageSmoothingQuality: "low", drawImage: vi.fn() },
    blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }),
    canvases: [],
    toBlobArgs: [],
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    canvas.canvases.push(this);
    return canvas.context as unknown as CanvasRenderingContext2D;
  } as unknown as typeof HTMLCanvasElement.prototype.getContext);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
    (callback, mimeType, quality) => {
      canvas.toBlobArgs.push([mimeType, quality]);
      callback(canvas.blob);
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("web openSendImage", () => {
  it("reports the decoded image's natural size and frees it on release", async () => {
    const source = await openSendImage("blob:photo");

    expect(FakeImage.last?.src).toBe("blob:photo");
    expect(source.width).toBe(4000);
    expect(source.height).toBe(3000);

    source.release();
    expect(FakeImage.last?.src).toBe("");
  });

  it("tells the user to re-attach an image that cannot be decoded, and drops it", async () => {
    FakeImage.decodeFails = true;

    await expect(openSendImage("blob:broken")).rejects.toThrow(
      "The image could not be read. Remove it and attach it again.",
    );
    expect(FakeImage.last?.src).toBe("");
  });

  it("draws the image smoothly at the requested size and returns it base64-encoded", async () => {
    const source = await openSendImage("blob:photo");

    const encoded = await source.encode({ width: 1600, height: 1200 }, "image/webp", 0.8);

    expect(encoded).toEqual({ data: "AQID", mimeType: "image/webp" });
    expect(canvas.context?.imageSmoothingEnabled).toBe(true);
    expect(canvas.context?.imageSmoothingQuality).toBe("high");
    expect(canvas.context?.drawImage).toHaveBeenCalledWith(FakeImage.last, 0, 0, 1600, 1200);
    expect(canvas.toBlobArgs).toEqual([["image/webp", 0.8]]);
    // The backing store is released as soon as the bytes are out.
    expect(canvas.canvases[0]?.width).toBe(0);
    expect(canvas.canvases[0]?.height).toBe(0);
  });

  it("reports the format the browser actually produced when it cannot encode the one asked for", async () => {
    canvas.blob = new Blob([new Uint8Array([255])], { type: "image/png" });
    const source = await openSendImage("blob:photo");

    const encoded = await source.encode({ width: 10, height: 10 }, "image/webp", 0.8);

    expect(encoded).toEqual({ data: "/w==", mimeType: "image/png" });
  });

  it("fails clearly when the browser produces no encoding, still releasing the canvas", async () => {
    canvas.blob = null;
    const source = await openSendImage("blob:photo");

    await expect(source.encode({ width: 800, height: 600 }, "image/jpeg", 0.9)).rejects.toThrow(
      "Image encoding failed.",
    );
    expect(canvas.canvases[0]?.width).toBe(0);
    expect(canvas.canvases[0]?.height).toBe(0);
  });

  it("fails clearly when the browser offers no 2D canvas", async () => {
    canvas.context = null;
    const source = await openSendImage("blob:photo");

    await expect(source.encode({ width: 800, height: 600 }, "image/jpeg", 0.9)).rejects.toThrow(
      "Image processing is unavailable.",
    );
    expect(canvas.toBlobArgs).toEqual([]);
  });
});
