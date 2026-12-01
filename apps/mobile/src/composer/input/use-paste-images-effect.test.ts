/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ImageAttachment } from "@/composer/types";

const clipboard = vi.hoisted(() => ({
  collect: vi.fn(),
  save: vi.fn(),
}));

vi.mock("@/constants/platform", () => ({ isWeb: true }));
vi.mock("@/attachments/image-attachments-from-files", () => ({
  collectImageFilesFromClipboardData: clipboard.collect,
  filesToImageAttachments: clipboard.save,
}));

import { usePasteImagesEffect } from "./use-paste-images-effect";

const image = { id: "img-1" } as ImageAttachment;

function createDeferredSave() {
  let resolve!: (images: ImageAttachment[]) => void;
  clipboard.save.mockReturnValue(
    new Promise<ImageAttachment[]>((done) => {
      resolve = done;
    }),
  );
  return { resolve: (images: ImageAttachment[]) => resolve(images) };
}

function paste(textarea: HTMLElement) {
  const event = new Event("paste", { cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {} });
  textarea.dispatchEvent(event);
}

function renderPasteEffect(overrides: { trackImagePasteSave?: (save: Promise<unknown>) => void }) {
  const textarea = document.createElement("textarea");
  const onAddImages = vi.fn();
  const baseProps = {
    textarea,
    isConnected: true,
    disabled: false,
    isDictating: false,
    isRealtimeVoiceForCurrentAgent: false,
    onAddImages,
    trackImagePasteSave: overrides.trackImagePasteSave,
  };
  const view = renderHook((props: typeof baseProps) => usePasteImagesEffect(props), {
    initialProps: baseProps,
  });
  return { textarea, onAddImages, baseProps, view };
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("usePasteImagesEffect", () => {
  beforeEach(() => {
    clipboard.collect.mockReset();
    clipboard.save.mockReset();
    clipboard.collect.mockReturnValue([new File(["x"], "paste.png", { type: "image/png" })]);
  });

  it("still adds the image when the input is disabled during the save", async () => {
    const save = createDeferredSave();
    const { textarea, onAddImages, baseProps, view } = renderPasteEffect({});

    paste(textarea);
    view.rerender({ ...baseProps, disabled: true });
    save.resolve([image]);
    await flush();

    expect(onAddImages).toHaveBeenCalledExactlyOnceWith([image]);
  });

  it("tracks the save until the image has been added", async () => {
    const save = createDeferredSave();
    const trackImagePasteSave = vi.fn();
    const { textarea, onAddImages } = renderPasteEffect({ trackImagePasteSave });

    paste(textarea);
    expect(trackImagePasteSave).toHaveBeenCalledOnce();
    const tracked = trackImagePasteSave.mock.calls[0]?.[0] as Promise<unknown>;

    let settled = false;
    void tracked.then(() => {
      settled = true;
      return undefined;
    });
    await flush();
    expect(settled).toBe(false);

    save.resolve([image]);
    await tracked;
    expect(onAddImages).toHaveBeenCalledOnce();
  });

  it("drops the image when the input unmounts during the save", async () => {
    const save = createDeferredSave();
    const { textarea, onAddImages, view } = renderPasteEffect({});

    paste(textarea);
    view.unmount();
    save.resolve([image]);
    await flush();

    expect(onAddImages).not.toHaveBeenCalled();
  });
});

describe("usePasteImagesEffect ignored pastes", () => {
  beforeEach(() => {
    clipboard.collect.mockReset();
    clipboard.save.mockReset();
    clipboard.collect.mockReturnValue([new File(["x"], "paste.png", { type: "image/png" })]);
  });

  function pasteEvent(textarea: HTMLElement): Event {
    const event = new Event("paste", { cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {} });
    textarea.dispatchEvent(event);
    return event;
  }

  it("listens for nothing without an image handler or an input", () => {
    const textarea = document.createElement("textarea");
    const props = {
      textarea,
      isConnected: true,
      disabled: false,
      isDictating: false,
      isRealtimeVoiceForCurrentAgent: false,
      onAddImages: undefined,
    };
    renderHook(() => usePasteImagesEffect(props));
    renderHook(() => usePasteImagesEffect({ ...props, textarea: null, onAddImages: vi.fn() }));

    pasteEvent(textarea);

    expect(clipboard.collect).not.toHaveBeenCalled();
  });

  it("leaves pastes alone while disconnected or when they hold no image", () => {
    const { textarea, baseProps, view } = renderPasteEffect({});
    view.rerender({ ...baseProps, isConnected: false });
    expect(pasteEvent(textarea).defaultPrevented).toBe(false);
    expect(clipboard.collect).not.toHaveBeenCalled();

    view.rerender(baseProps);
    clipboard.collect.mockReturnValue([]);
    expect(pasteEvent(textarea).defaultPrevented).toBe(false);
    expect(clipboard.save).not.toHaveBeenCalled();
  });

  it("adds nothing when the pasted files produce no images or fail to save", async () => {
    const saves: Promise<unknown>[] = [];
    const { textarea, onAddImages } = renderPasteEffect({
      trackImagePasteSave: (save) => saves.push(save),
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    clipboard.save.mockResolvedValueOnce([]);
    pasteEvent(textarea);
    clipboard.save.mockRejectedValueOnce(new Error("decode failed"));
    pasteEvent(textarea);
    await Promise.all(saves);

    expect(onAddImages).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith(
      "[MessageInput] Failed to process pasted images:",
      expect.any(Error),
    );
    consoleError.mockRestore();
  });
});
