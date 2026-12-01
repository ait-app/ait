/** @vitest-environment jsdom */
import React, { createRef, forwardRef, useImperativeHandle } from "react";
import { act, cleanup, render } from "@testing-library/react";
import type { NativeSyntheticEvent, TextInputKeyPressEventData } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalInput, type TerminalInputHandle } from "./terminal-input.native";

interface CapturedInputProps {
  onChangeText: (text: string) => void;
  onKeyPress: (event: NativeSyntheticEvent<TextInputKeyPressEventData>) => void;
  onFocus: () => void;
  onBlur: () => void;
}

const harness = vi.hoisted(() => ({
  props: null as CapturedInputProps | null,
  handle: {
    focus: vi.fn(),
    blur: vi.fn(),
    isFocused: vi.fn(() => false),
    replaceText: vi.fn(),
  },
  frames: [] as { id: number; callback: FrameRequestCallback }[],
}));

// The editing input is a native view; record its callbacks and expose an imperative handle the
// terminal input drives.
vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: forwardRef<unknown, CapturedInputProps>(function EditingTextInput(props, ref) {
    harness.props = props;
    useImperativeHandle(ref, () => harness.handle);
    return null;
  }),
}));

function keyPress(key: string): NativeSyntheticEvent<TextInputKeyPressEventData> {
  return { nativeEvent: { key } } as NativeSyntheticEvent<TextInputKeyPressEventData>;
}

function inputProps(): CapturedInputProps {
  if (!harness.props) throw new Error("terminal input did not render");
  return harness.props;
}

function renderInput(isKeyboardVisible = false) {
  const ref = createRef<TerminalInputHandle>();
  const onFocus = vi.fn();
  const onInput = vi.fn();
  const onTerminalKey = vi.fn();
  const view = render(
    <TerminalInput
      ref={ref}
      isKeyboardVisible={isKeyboardVisible}
      onFocus={onFocus}
      onInput={onInput}
      onTerminalKey={onTerminalKey}
    />,
  );
  return { ref, onFocus, onInput, onTerminalKey, view };
}

describe("TerminalInput", () => {
  beforeEach(() => {
    let nextFrame = 1;
    harness.frames = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const id = nextFrame++;
      harness.frames.push({ id, callback });
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      harness.frames = harness.frames.filter((frame) => frame.id !== id);
    });
  });

  afterEach(() => {
    cleanup();
    harness.props = null;
    harness.handle.isFocused.mockReturnValue(false);
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it("focuses an unfocused input and clears stale native text first", () => {
    const { ref } = renderInput();

    act(() => ref.current?.focus());

    expect(harness.handle.replaceText).toHaveBeenCalledWith("");
    expect(harness.handle.focus).toHaveBeenCalledOnce();
    expect(harness.handle.blur).not.toHaveBeenCalled();
    expect(harness.frames).toHaveLength(0);
  });

  it("leaves a focused input alone while the keyboard is already visible", () => {
    const { ref, onFocus } = renderInput(true);
    act(() => inputProps().onFocus());
    expect(onFocus).toHaveBeenCalledOnce();

    act(() => ref.current?.showKeyboard());

    expect(harness.handle.replaceText).toHaveBeenCalledWith("");
    expect(harness.handle.focus).not.toHaveBeenCalled();
    expect(harness.handle.blur).not.toHaveBeenCalled();
  });

  it("refocuses a focused input on the next frame to bring back a hidden keyboard", () => {
    const { ref } = renderInput(false);
    harness.handle.isFocused.mockReturnValue(true);

    act(() => ref.current?.showKeyboard());

    expect(harness.handle.blur).toHaveBeenCalledOnce();
    expect(harness.handle.focus).toHaveBeenCalledOnce();
    expect(harness.frames).toHaveLength(1);

    act(() => harness.frames[0].callback(0));
    expect(harness.handle.focus).toHaveBeenCalledTimes(2);
  });

  it("cancels a pending refocus frame when blurred or unmounted", () => {
    const { ref, view } = renderInput(false);
    harness.handle.isFocused.mockReturnValue(true);

    act(() => ref.current?.showKeyboard());
    expect(harness.frames).toHaveLength(1);
    act(() => ref.current?.blur());
    expect(harness.frames).toHaveLength(0);
    expect(harness.handle.blur).toHaveBeenCalledTimes(2);
    expect(harness.handle.replaceText).toHaveBeenLastCalledWith("");

    act(() => ref.current?.showKeyboard());
    expect(harness.frames).toHaveLength(1);
    view.unmount();
    expect(harness.frames).toHaveLength(0);
  });

  it("forwards typed text and terminal keys, and clears the native buffer on submit", () => {
    const { onInput, onTerminalKey } = renderInput();
    const props = inputProps();

    act(() => props.onKeyPress(keyPress("l")));
    act(() => props.onKeyPress(keyPress("s")));
    act(() => props.onChangeText("ls"));
    act(() => props.onChangeText("ls -la"));
    act(() => props.onKeyPress(keyPress("ArrowUp")));
    expect(onInput.mock.calls.map(([data]) => data)).toEqual(["l", "s", " -la"]);
    expect(onTerminalKey).toHaveBeenCalledWith("ArrowUp");
    expect(harness.handle.replaceText).not.toHaveBeenCalled();

    act(() => props.onKeyPress(keyPress("Enter")));
    expect(onInput).toHaveBeenLastCalledWith("\r");
    expect(harness.handle.replaceText).toHaveBeenCalledWith("");

    act(() => props.onChangeText("paste\nmore"));
    expect(onInput).toHaveBeenCalledTimes(4);
    expect(harness.handle.replaceText).toHaveBeenCalledTimes(2);
  });

  it("resets the composition state when the input loses focus", () => {
    const { onInput } = renderInput();
    const props = inputProps();

    act(() => props.onChangeText("teh"));
    act(() => props.onChangeText("the"));
    act(() => props.onBlur());
    expect(harness.handle.replaceText).toHaveBeenCalledWith("");

    act(() => props.onChangeText("nihao"));
    act(() => props.onChangeText("你好"));
    expect(onInput.mock.calls.map(([data]) => data)).toEqual([
      "teh",
      "nihao",
      "\x7f\x7f\x7f\x7f\x7f你好",
    ]);
  });

  it("does not send a deletion the keyboard made without a Backspace key", () => {
    const { onInput } = renderInput();
    const props = inputProps();

    act(() => props.onChangeText("abc"));
    act(() => props.onChangeText("ab"));

    expect(onInput.mock.calls.map(([data]) => data)).toEqual(["abc"]);
  });
});
