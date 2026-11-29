/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFilePicker } from "./use-file-picker";

const env = vi.hoisted(() => ({
  web: true,
  dialogOpen: undefined as unknown,
  getDocumentAsync: vi.fn(),
  readDesktopFileBytes: vi.fn(),
  fileBytes: vi.fn(),
}));

vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return env.web;
  },
}));
vi.mock("@/desktop/host", () => ({
  getDesktopHost: () =>
    env.dialogOpen === undefined ? null : { dialog: { open: env.dialogOpen } },
  isElectronRuntime: () => env.dialogOpen !== undefined,
}));
vi.mock("@/attachments/selected-file", () => ({ readDesktopFileBytes: env.readDesktopFileBytes }));
vi.mock("expo-document-picker", () => ({ getDocumentAsync: env.getDocumentAsync }));
vi.mock("expo-file-system", () => ({
  File: class {
    constructor(readonly uri: string) {}
    bytes() {
      return env.fileBytes(this.uri);
    }
  },
}));

function pendingInput(): HTMLInputElement {
  const input = document.body.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("No file input is open");
  return input;
}

/** jsdom's File has no arrayBuffer(); the picker only reads name, type and bytes. */
function browserFile(name: string, type: string, bytes: number[]): File {
  return { name, type, arrayBuffer: async () => new Uint8Array(bytes).buffer } as File;
}

function chooseFiles(input: HTMLInputElement, files: File[]): void {
  Object.defineProperty(input, "files", { configurable: true, value: files });
  input.dispatchEvent(new Event("change"));
}

beforeEach(() => {
  env.web = true;
  env.dialogOpen = undefined;
  env.getDocumentAsync.mockReset();
  env.readDesktopFileBytes.mockReset();
  env.fileBytes.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("useFilePicker in the browser", () => {
  it("opens a multi-file input and returns what the user chose", async () => {
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    const { result } = renderHook(() => useFilePicker());

    const picking = result.current.pickFiles();
    const input = pendingInput();
    expect(click).toHaveBeenCalledOnce();
    expect(input.multiple).toBe(true);

    chooseFiles(input, [
      browserFile("notes.txt", "text/plain", [1, 2, 3]),
      browserFile("photo.png", "", [0]),
    ]);
    const files = await picking;

    expect(files?.map((file) => [file.fileName, file.mimeType])).toEqual([
      ["notes.txt", "text/plain"],
      // The browser gave no type, so it is derived from the extension.
      ["photo.png", "image/png"],
    ]);
    await expect(files?.[0]?.readBytes()).resolves.toEqual(new Uint8Array([1, 2, 3]));
  });

  it("returns nothing when the dialog is cancelled or closes empty", async () => {
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    const { result } = renderHook(() => useFilePicker());

    const cancelled = result.current.pickFiles();
    pendingInput().dispatchEvent(new Event("cancel"));
    await expect(cancelled).resolves.toBeNull();
    document.body.replaceChildren();

    const empty = result.current.pickFiles();
    chooseFiles(pendingInput(), []);
    await expect(empty).resolves.toBeNull();
  });

  it("ignores a second request while a picker is already open", async () => {
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    const { result } = renderHook(() => useFilePicker());

    const first = result.current.pickFiles();
    await expect(result.current.pickFiles()).resolves.toBeNull();
    expect(document.body.querySelectorAll('input[type="file"]')).toHaveLength(1);

    pendingInput().dispatchEvent(new Event("cancel"));
    await first;
    document.body.replaceChildren();

    // The guard is released once the first pick settles.
    const next = result.current.pickFiles();
    expect(document.body.querySelectorAll('input[type="file"]')).toHaveLength(1);
    pendingInput().dispatchEvent(new Event("cancel"));
    await next;
  });

  it("removes its hidden input after a minute", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    const { result } = renderHook(() => useFilePicker());

    const picking = result.current.pickFiles();
    const input = pendingInput();
    input.dispatchEvent(new Event("cancel"));
    await picking;
    expect(input.isConnected).toBe(true);

    vi.advanceTimersByTime(60_000); // virtual time
    expect(input.isConnected).toBe(false);
  });
});

describe("useFilePicker in the desktop app", () => {
  it("uses the native dialog and reads bytes through the desktop bridge", async () => {
    env.dialogOpen = vi.fn(async () => ["/home/me/report.pdf", "C:\\shots\\screen.PNG"]);
    env.readDesktopFileBytes.mockResolvedValue(new Uint8Array([9]));
    const { result } = renderHook(() => useFilePicker());

    const files = await result.current.pickFiles();

    expect(env.dialogOpen).toHaveBeenCalledWith({ directory: false, multiple: true });
    expect(files?.map((file) => [file.fileName, file.mimeType])).toEqual([
      ["report.pdf", "application/octet-stream"],
      ["screen.PNG", "image/png"],
    ]);
    expect(env.readDesktopFileBytes).not.toHaveBeenCalled();
    await expect(files?.[1]?.readBytes()).resolves.toEqual(new Uint8Array([9]));
    expect(env.readDesktopFileBytes).toHaveBeenCalledWith("C:\\shots\\screen.PNG");
    expect(document.body.querySelector("input")).toBeNull();
  });

  it("accepts a single path and treats an empty selection as cancelled", async () => {
    const { result } = renderHook(() => useFilePicker());

    env.dialogOpen = vi.fn(async () => "/tmp/one.txt");
    await expect(result.current.pickFiles()).resolves.toHaveLength(1);

    env.dialogOpen = vi.fn(async () => null);
    await expect(result.current.pickFiles()).resolves.toBeNull();

    env.dialogOpen = vi.fn(async () => []);
    await expect(result.current.pickFiles()).resolves.toBeNull();
  });

  it("fails loudly when the desktop bridge has no dialog, then recovers", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    env.dialogOpen = "not a function";
    const { result } = renderHook(() => useFilePicker());

    await expect(result.current.pickFiles()).rejects.toThrow(
      "Desktop dialog API is not available.",
    );
    expect(logged).toHaveBeenCalledWith("[FilePicker] Failed to pick files:", expect.any(Error));

    env.dialogOpen = vi.fn(async () => "/tmp/one.txt");
    await expect(result.current.pickFiles()).resolves.toHaveLength(1);
  });
});

describe("useFilePicker on a phone", () => {
  beforeEach(() => {
    env.web = false;
  });

  it("returns the documents picked from the system sheet", async () => {
    env.getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [
        { name: "spec.pdf", mimeType: "application/pdf", uri: "file:///cache/spec.pdf" },
        { name: "shot.jpg", uri: "file:///cache/shot.jpg" },
      ],
    });
    env.fileBytes.mockResolvedValue(new Uint8Array([7, 7]));
    const { result } = renderHook(() => useFilePicker());

    const files = await result.current.pickFiles();

    expect(env.getDocumentAsync).toHaveBeenCalledWith({
      multiple: true,
      copyToCacheDirectory: true,
    });
    expect(files?.map((file) => [file.fileName, file.mimeType])).toEqual([
      ["spec.pdf", "application/pdf"],
      ["shot.jpg", "image/jpeg"],
    ]);
    await expect(files?.[0]?.readBytes()).resolves.toEqual(new Uint8Array([7, 7]));
    expect(env.fileBytes).toHaveBeenCalledWith("file:///cache/spec.pdf");
  });

  it("returns nothing when the sheet is dismissed", async () => {
    const { result } = renderHook(() => useFilePicker());

    env.getDocumentAsync.mockResolvedValue({ canceled: true, assets: null });
    await expect(result.current.pickFiles()).resolves.toBeNull();

    env.getDocumentAsync.mockResolvedValue({ canceled: false, assets: [] });
    await expect(result.current.pickFiles()).resolves.toBeNull();
  });
});
