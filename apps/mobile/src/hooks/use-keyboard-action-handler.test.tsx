/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KeyboardActionDefinition } from "@/keyboard/keyboard-action-dispatcher";
import {
  KeyboardActionDispatcherProvider,
  useKeyboardActionDispatcher,
} from "@/keyboard/keyboard-action-dispatcher-context";
import { useKeyboardActionHandler } from "./use-keyboard-action-handler";

type HandlerInput = Parameters<typeof useKeyboardActionHandler>[0];

const SEND: KeyboardActionDefinition = { id: "message-input.send", scope: "message-input" };
const FOCUS: KeyboardActionDefinition = { id: "message-input.focus", scope: "message-input" };

function wrapper({ children }: { children: ReactNode }) {
  return <KeyboardActionDispatcherProvider>{children}</KeyboardActionDispatcherProvider>;
}

/** Mounts two handlers under one dispatcher, in registration order `first` then `second`. */
function mountPair(first: HandlerInput, second: HandlerInput) {
  return renderHook(
    (props: { first: HandlerInput; second: HandlerInput }) => {
      useKeyboardActionHandler(props.first);
      useKeyboardActionHandler(props.second);
      return useKeyboardActionDispatcher();
    },
    { wrapper, initialProps: { first, second } },
  );
}

function handler(overrides: Partial<HandlerInput> = {}): HandlerInput {
  return {
    handlerId: "handler",
    actions: ["message-input.send"],
    enabled: true,
    priority: 0,
    handle: vi.fn(() => true),
    ...overrides,
  };
}

afterEach(cleanup);

describe("useKeyboardActionHandler", () => {
  it("receives the actions it registered for and nothing else", () => {
    const input = handler();
    const view = renderHook(
      () => {
        useKeyboardActionHandler(input);
        return useKeyboardActionDispatcher();
      },
      { wrapper },
    );

    expect(view.result.current.dispatch(SEND)).toBe(true);
    expect(input.handle).toHaveBeenCalledExactlyOnceWith(SEND);
    expect(view.result.current.dispatch(FOCUS)).toBe(false);
    expect(input.handle).toHaveBeenCalledOnce();
  });

  it("calls the latest callback without changing which handler is reached first", () => {
    const first = handler({ handlerId: "first" });
    const second = handler({ handlerId: "second" });
    const view = mountPair(first, second);

    view.result.current.dispatch(SEND);
    expect(second.handle).toHaveBeenCalledOnce();
    expect(first.handle).not.toHaveBeenCalled();

    // A re-render of the older handler with a new callback and a new actions array must not
    // jump it ahead of the handler registered after it.
    const firstNext = handler({ handlerId: "first", actions: ["message-input.send"] });
    const secondNext = handler({ handlerId: "second" });
    view.rerender({ first: firstNext, second: secondNext });
    view.result.current.dispatch(SEND);

    expect(secondNext.handle).toHaveBeenCalledOnce();
    expect(second.handle).toHaveBeenCalledOnce();
    expect(firstNext.handle).not.toHaveBeenCalled();
  });

  it("falls through to the next handler while one is disabled or inactive", () => {
    const first = handler({ handlerId: "first" });
    const second = handler({ handlerId: "second", enabled: false });
    const view = mountPair(first, second);

    view.result.current.dispatch(SEND);
    expect(second.handle).not.toHaveBeenCalled();
    expect(first.handle).toHaveBeenCalledOnce();

    // Re-enabling takes effect without re-registering; isActive is consulted on every dispatch.
    let active = false;
    const secondActive = handler({ handlerId: "second", isActive: () => active });
    view.rerender({ first, second: secondActive });
    view.result.current.dispatch(SEND);
    expect(secondActive.handle).not.toHaveBeenCalled();
    expect(first.handle).toHaveBeenCalledTimes(2);

    active = true;
    view.result.current.dispatch(SEND);
    expect(secondActive.handle).toHaveBeenCalledOnce();
    expect(first.handle).toHaveBeenCalledTimes(2);
  });

  it("lets a handler decline so the next one can take the action", () => {
    const first = handler({ handlerId: "first" });
    const second = handler({ handlerId: "second", handle: vi.fn(() => false) });
    const view = mountPair(first, second);

    expect(view.result.current.dispatch(SEND)).toBe(true);
    expect(second.handle).toHaveBeenCalledOnce();
    expect(first.handle).toHaveBeenCalledOnce();
  });

  it("re-registers when its actions change and unregisters on unmount", () => {
    const view = renderHook(
      (props: HandlerInput) => {
        useKeyboardActionHandler(props);
        return useKeyboardActionDispatcher();
      },
      { wrapper, initialProps: handler() },
    );
    const dispatcher = view.result.current;

    const next = handler({ actions: ["message-input.focus"] });
    view.rerender(next);
    expect(dispatcher.dispatch(SEND)).toBe(false);
    expect(dispatcher.dispatch(FOCUS)).toBe(true);
    expect(next.handle).toHaveBeenCalledExactlyOnceWith(FOCUS);

    view.unmount();
    expect(dispatcher.dispatch(FOCUS)).toBe(false);
  });

  it("refuses to run outside the dispatcher provider", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => renderHook(() => useKeyboardActionHandler(handler()))).toThrow(
        "useKeyboardActionDispatcher must be used within its provider",
      );
    } finally {
      logged.mockRestore();
    }
  });
});
