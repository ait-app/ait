// @vitest-environment jsdom
import React, { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BottomSheetScope } from "@/components/ui/bottom-sheet-scope";
import { EditingTextInput } from "./text-input.native";
import type { EditingTextInputHandle } from "./types";

const bottomSheetTextInputRender = vi.hoisted(() => vi.fn());
const pasteInput = vi.hoisted(() => ({
  onPaste: null as null | ((error: string | null | undefined, files: unknown[]) => void),
}));

vi.mock("@gorhom/bottom-sheet", async () => {
  const ReactModule = await import("react");
  return {
    BottomSheetTextInput: ReactModule.forwardRef<HTMLInputElement, Record<string, unknown>>(
      (props, ref) => {
        bottomSheetTextInputRender(props);
        return ReactModule.createElement("input", {
          ...props,
          ref,
          "data-bottom-sheet-input": true,
        });
      },
    ),
  };
});

vi.mock("@mattermost/react-native-paste-input", async () => {
  const ReactModule = await import("react");
  return {
    default: ReactModule.forwardRef<HTMLInputElement, Record<string, unknown>>(
      ({ onPaste, ...props }, ref) => {
        pasteInput.onPaste = onPaste as typeof pasteInput.onPaste;
        return ReactModule.createElement("input", { ...props, ref, "data-paste-input": true });
      },
    ),
  };
});

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
  bottomSheetTextInputRender.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  if (root && container) {
    act(() => {
      root?.unmount();
    });
    container.remove();
  }
  root = null;
  container = null;
});

function noop() {}

function createHandleRecorder() {
  const handleRef = createRef<EditingTextInputHandle>();
  const received: (EditingTextInputHandle | null)[] = [];
  function assignHandle(handle: EditingTextInputHandle | null) {
    received.push(handle);
    handleRef.current = handle;
  }
  return { handleRef, received, assignHandle };
}

describe("EditingTextInputNative", () => {
  it("uses the bottom-sheet input only inside a bottom sheet", () => {
    act(() => {
      root?.render(
        <>
          <EditingTextInput testID="outside" />
          <BottomSheetScope>
            <EditingTextInput testID="inside" />
          </BottomSheetScope>
        </>,
      );
    });

    expect(
      container?.querySelector('[data-testid="outside"]')?.getAttribute("data-bottom-sheet-input"),
    ).toBeNull();
    expect(bottomSheetTextInputRender).toHaveBeenCalledOnce();
    expect(bottomSheetTextInputRender.mock.calls[0]?.[0]).toMatchObject({ testID: "inside" });
  });

  it("keeps its editing handle and selection when native editing rerenders the leaf", () => {
    const { handleRef, received, assignHandle } = createHandleRecorder();
    act(() =>
      root?.render(<EditingTextInput ref={assignHandle} initialValue="initial" multiline />),
    );
    const input = container?.querySelector("textarea");
    if (!input) throw new Error("Expected native editing surface");
    const handle = handleRef.current;
    act(() => {
      handle?.focus();
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (!setValue) throw new Error("Expected input value setter");
      setValue.call(input, "native edit");
      input.setSelectionRange(2, 5);
      input.dispatchEvent(new InputEvent("input", { bubbles: true, data: "native edit" }));
    });
    expect(handleRef.current).toBe(handle);
    expect(received).toEqual([handle]);
    expect(handle?.getText()).toBe("native edit");
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 5]);
    expect(document.activeElement).toBe(input);
    act(() => root?.unmount());
    root = null;
    expect(received).toEqual([handle, null]);
  });

  it("clears text via clear() when replaceText receives an empty string", () => {
    const handleRef = createRef<EditingTextInputHandle>();

    act(() => {
      root?.render(<EditingTextInput ref={handleRef} initialValue="initial" onChangeText={noop} />);
    });

    expect(handleRef.current?.getText()).toBe("initial");

    act(() => {
      handleRef.current?.replaceText("");
    });

    expect(handleRef.current?.getText()).toBe("");
  });

  it("replaces the native input when resetting the editor", () => {
    const handleRef = createRef<EditingTextInputHandle>();

    act(() => {
      root?.render(
        <EditingTextInput
          ref={handleRef}
          initialValue="line one\nline two\nline three"
          onChangeText={noop}
        />,
      );
    });
    const grownInput = container?.querySelector("input");
    const handle = handleRef.current;

    act(() => {
      handleRef.current?.reset();
    });

    expect(container?.querySelector("input")).not.toBe(grownInput);
    expect(handleRef.current).toBe(handle);
  });

  it("restores focus after replacing a reset native input", () => {
    const handleRef = createRef<EditingTextInputHandle>();

    act(() => {
      root?.render(<EditingTextInput ref={handleRef} initialValue="message" />);
    });
    const originalInput = container?.querySelector("input");
    if (!originalInput) throw new Error("Expected native input");
    Object.assign(originalInput, { isFocused: () => true });
    originalInput.focus();

    act(() => {
      handleRef.current?.reset();
    });

    expect(document.activeElement).toBe(container?.querySelector("input"));
  });

  it("focuses the replacement input when focus is requested before an editor reset remounts", () => {
    const handleRef = createRef<EditingTextInputHandle>();

    act(() => {
      root?.render(<EditingTextInput ref={handleRef} initialValue="stale" />);
    });
    const originalInput = container?.querySelector("input");
    if (!originalInput) throw new Error("Expected native input");
    const originalFocus = vi.spyOn(originalInput, "focus");

    act(() => {
      handleRef.current?.reset();
      handleRef.current?.focus();
    });

    const replacementInput = container?.querySelector("input");
    expect(replacementInput).not.toBe(originalInput);
    expect(originalFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(replacementInput);
  });

  it("drops a pending focus restore when blur is requested before an editor reset remounts", () => {
    const handleRef = createRef<EditingTextInputHandle>();

    act(() => {
      root?.render(<EditingTextInput ref={handleRef} initialValue="stale" />);
    });
    const originalInput = container?.querySelector("input");
    if (!originalInput) throw new Error("Expected native input");
    Object.assign(originalInput, { isFocused: () => true });
    originalInput.focus();

    act(() => {
      handleRef.current?.reset();
      handleRef.current?.blur();
    });

    expect(document.activeElement).not.toBe(container?.querySelector("input"));
  });

  it("updates textRef and text when replaceText receives non-empty text", () => {
    const handleRef = createRef<EditingTextInputHandle>();

    act(() => {
      root?.render(<EditingTextInput ref={handleRef} initialValue="hello" />);
    });

    expect(handleRef.current?.getText()).toBe("hello");

    act(() => {
      handleRef.current?.replaceText("world", { start: 0, end: 5 });
    });

    expect(handleRef.current?.getText()).toBe("world");
  });
});

describe("EditingTextInputNative with an image paste handler", () => {
  function renderPasteInput(onPasteImages = vi.fn(), onPasteError = vi.fn()) {
    const handleRef = createRef<EditingTextInputHandle>();
    act(() => {
      root?.render(
        <EditingTextInput
          ref={handleRef}
          initialValue="draft"
          onPasteImages={onPasteImages}
          onPasteError={onPasteError}
        />,
      );
    });
    const input = container?.querySelector<HTMLInputElement>("[data-paste-input]");
    if (!input) throw new Error("Expected the paste-aware input");
    return { handle: handleRef, input, onPasteImages, onPasteError };
  }

  it("hands pasted images to the caller and reports a paste that failed", () => {
    const { onPasteImages, onPasteError } = renderPasteInput();
    const files = [{ uri: "file:///a.png", type: "image/png", fileName: "a.png", fileSize: 1 }];

    act(() => pasteInput.onPaste?.(null, files));
    act(() => pasteInput.onPaste?.(null, []));
    act(() => pasteInput.onPaste?.("Clipboard unavailable", []));

    expect(onPasteImages).toHaveBeenCalledExactlyOnceWith(files);
    expect(onPasteError).toHaveBeenCalledExactlyOnceWith("Clipboard unavailable");
  });

  it("drives a native input that can replace text and select in place", () => {
    const { handle, input } = renderPasteInput();
    const native = {
      replaceText: vi.fn(),
      setSelection: vi.fn(),
      getNativeRef: () => "native-node",
      isFocused: () => true,
    };
    Object.assign(input, native);

    act(() => handle.current?.replaceText("next", { start: 1, end: 2 }));
    act(() => handle.current?.setSelection({ start: 0, end: 4 }));

    expect(native.replaceText).toHaveBeenCalledExactlyOnceWith("next", { start: 1, end: 2 });
    expect(native.setSelection).toHaveBeenCalledExactlyOnceWith(0, 4);
    expect(handle.current?.getText()).toBe("next");
    expect(handle.current?.isFocused()).toBe(true);
    expect(handle.current?.getNativeRef()).toBe("native-node");

    act(() => handle.current?.reset());
    expect(native.replaceText).toHaveBeenLastCalledWith("");
    expect(handle.current?.getText()).toBe("");
  });

  it("falls back to native props for an input without those methods", () => {
    const { handle, input } = renderPasteInput();
    const setNativeProps = vi.fn();
    Object.assign(input, { setNativeProps });

    act(() => handle.current?.setSelection({ start: 1, end: 3 }));
    act(() => handle.current?.replaceText("plain"));

    expect(setNativeProps.mock.calls).toEqual([
      [{ selection: { start: 1, end: 3 } }],
      [{ text: "plain" }],
    ]);
    expect(handle.current?.getNativeRef()).toBe(input);
  });
});

describe("EditingTextInputNative focus", () => {
  it("blurs the input and reports whether it has focus", () => {
    const handleRef = createRef<EditingTextInputHandle>();
    act(() => {
      root?.render(<EditingTextInput ref={handleRef} initialValue="text" />);
    });
    const input = container?.querySelector("input");
    if (!input) throw new Error("Expected native input");

    act(() => handleRef.current?.focus());
    expect(document.activeElement).toBe(input);
    expect(handleRef.current?.isFocused()).toBe(true);

    act(() => handleRef.current?.blur());
    expect(document.activeElement).not.toBe(input);
    expect(handleRef.current?.isFocused()).toBe(false);
  });
});
