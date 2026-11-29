/** @vitest-environment jsdom */
import React, { createRef, useImperativeHandle, type RefObject } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutChangeEvent } from "react-native";
import type { TerminalEmulatorHandle } from "@/components/terminal-emulator-contract";
import type { PaneFindHandle, PaneFindProps } from "@/pane-find";
import type { TerminalFindResult } from "../runtime/terminal-emulator-runtime";
import { TerminalFind, type TerminalPaneFindHandle } from "./index";

const harness = vi.hoisted(() => ({
  focusWidget: vi.fn(),
  overlayOpen: false,
  onLayout: null as ((event: LayoutChangeEvent) => void) | null,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("@/lib/overlay-root", () => ({ hasActiveWebOverlay: () => harness.overlayOpen }));
// The shared widget has its own tests. This stand-in exposes the props the terminal feeds it and
// the callbacks a user triggers through it.
vi.mock("@/pane-find", async () => {
  const { isFindShortcut } = await import("@/pane-find/find-shortcut");
  return {
    isFindShortcut,
    findShortcutPlatform: () => ({ isMac: false }),
    PaneFind: (props: PaneFindProps & { ref?: React.Ref<PaneFindHandle> }) => {
      useImperativeHandle(props.ref, () => ({ focus: harness.focusWidget }), []);
      return (
        <div data-testid="pane-find">
          <input
            aria-label="query"
            value={props.query}
            onChange={(event) => props.onQueryChange(event.target.value)}
          />
          <span data-testid="status">{props.status}</span>
          <button disabled={!props.canNavigate} onClick={props.onNext} type="button">
            next
          </button>
          <button disabled={!props.canNavigate} onClick={props.onPrevious} type="button">
            previous
          </button>
          <button onClick={props.onClose} type="button">
            close
          </button>
        </div>
      );
    },
  };
});
// jsdom has no layout: the test reports the widget size through the handler the frame registers.
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    View: ({ onLayout, ...props }: React.ComponentProps<typeof actual.View>) => {
      if (onLayout) harness.onLayout = onLayout;
      return <actual.View {...props} />;
    },
  };
});

function createTerminal(withFind = true) {
  const find = { search: vi.fn(), clear: vi.fn(), setWidgetSize: vi.fn() };
  const terminal = {
    current: withFind ? { find } : {},
  } as unknown as RefObject<TerminalEmulatorHandle | null>;
  return { terminal, find };
}

function mount(options: { active?: boolean; withFind?: boolean } = {}) {
  const { terminal, find } = createTerminal(options.withFind ?? true);
  const ref = createRef<TerminalPaneFindHandle>();
  const focusTerminal = vi.fn();
  const element = (active: boolean) => (
    <TerminalFind ref={ref} terminal={terminal} active={active} focusTerminal={focusTerminal} />
  );
  const view = render(element(options.active ?? true));
  return {
    find,
    focusTerminal,
    handle: () => ref.current!,
    setActive: (active: boolean) => view.rerender(element(active)),
    unmount: () => view.unmount(),
  };
}

function open(handle: () => TerminalPaneFindHandle) {
  act(() => handle().open());
}

function type(text: string) {
  fireEvent.change(screen.getByLabelText("query"), { target: { value: text } });
}

function report(handle: () => TerminalPaneFindHandle, result: Partial<TerminalFindResult>) {
  act(() =>
    handle().update({
      resultIndex: -1,
      resultCount: 0,
      limited: false,
      placement: "top",
      ...result,
    }),
  );
}

function pressFind(init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "f",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    document.dispatchEvent(event);
  });
  return event;
}

function status(): string {
  return screen.getByTestId("status").textContent ?? "";
}

/** The absolutely positioned layer that pins the widget to the top or bottom of the pane. */
function overlay(): HTMLElement {
  return screen.getByTestId("pane-find").parentElement?.parentElement as HTMLElement;
}

describe("TerminalFind", () => {
  beforeEach(() => {
    harness.focusWidget.mockReset();
    harness.overlayOpen = false;
    harness.onLayout = null;
  });

  afterEach(() => {
    cleanup();
  });

  it("stays hidden until Find is requested", () => {
    const { handle } = mount();
    expect(screen.queryByTestId("pane-find")).toBeNull();

    open(handle);

    expect(screen.getByTestId("pane-find")).toBeTruthy();
    expect(status()).toBe("");
  });

  it("does not open for an inactive pane or a renderer without search", () => {
    const inactive = mount({ active: false });
    open(inactive.handle);
    expect(screen.queryByTestId("pane-find")).toBeNull();
    inactive.unmount();

    const noSearch = mount({ withFind: false });
    open(noSearch.handle);
    expect(screen.queryByTestId("pane-find")).toBeNull();
  });

  it("searches as the query changes and steps through matches", () => {
    const { handle, find } = mount();
    open(handle);

    type("needle");
    report(handle, { resultIndex: 0, resultCount: 2 });
    fireEvent.click(screen.getByText("next"));
    fireEvent.click(screen.getByText("previous"));

    expect(find.search.mock.calls).toEqual([
      ["needle"],
      ["needle", "next"],
      ["needle", "previous"],
    ]);
    expect((screen.getByLabelText("query") as HTMLInputElement).value).toBe("needle");
  });

  it("describes the search outcome next to the query", () => {
    const { handle } = mount();
    open(handle);
    report(handle, { resultCount: 4, resultIndex: 1 });
    // Nothing to describe before the user types.
    expect(status()).toBe("");

    type("needle");
    expect(status()).toBe('paneFind.position {"current":2,"total":"4"}');

    report(handle, { resultCount: 0 });
    expect(status()).toBe("paneFind.noMatches");
    expect((screen.getByText("next") as HTMLButtonElement).disabled).toBe(true);

    report(handle, { resultCount: 7, resultIndex: -1 });
    expect(status()).toBe('paneFind.total {"total":"7"}');
    expect((screen.getByText("next") as HTMLButtonElement).disabled).toBe(false);

    report(handle, { resultCount: 20_000, resultIndex: 9, limited: true });
    expect(status()).toBe('paneFind.position {"current":10,"total":"20000+"}');
  });

  it("moves to the bottom of the pane when the renderer says the top would cover the match", () => {
    const { handle } = mount();
    open(handle);
    expect(overlay().style.top).toBe("0px");
    expect(overlay().style.bottom).toBe("");

    report(handle, { placement: "bottom" });

    expect(overlay().style.bottom).toBe("0px");
    expect(overlay().style.top).toBe("");
  });

  it("tells the renderer how much room the widget takes", () => {
    const { handle, find } = mount();
    open(handle);

    act(() =>
      harness.onLayout?.({
        nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 44 } },
      } as LayoutChangeEvent),
    );

    expect(find.setWidgetSize).toHaveBeenCalledWith({ width: 320, height: 44 });
  });

  it("clears the search and returns focus to the terminal when closed", () => {
    const { handle, find, focusTerminal } = mount();
    open(handle);
    type("needle");

    fireEvent.click(screen.getByText("close"));

    expect(find.clear).toHaveBeenCalledTimes(1);
    expect(focusTerminal).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("pane-find")).toBeNull();
  });

  it("repeats the remembered query when reopened after closing", () => {
    const { handle, find } = mount();
    open(handle);
    type("needle");
    fireEvent.click(screen.getByText("close"));
    find.search.mockClear();

    open(handle);

    expect(find.search.mock.calls).toEqual([["needle"]]);
    expect((screen.getByLabelText("query") as HTMLInputElement).value).toBe("needle");
  });

  it("forgets the query when reset, for example when the terminal session changes", () => {
    const { handle, find } = mount();
    open(handle);
    type("needle");

    act(() => handle().reset());
    expect(screen.queryByTestId("pane-find")).toBeNull();
    find.search.mockClear();

    open(handle);

    expect(find.search).not.toHaveBeenCalled();
    expect((screen.getByLabelText("query") as HTMLInputElement).value).toBe("");
  });

  it("refocuses the widget without searching again when Find is requested while open", () => {
    const { handle, find } = mount();
    open(handle);
    type("needle");
    find.search.mockClear();
    harness.focusWidget.mockClear();

    open(handle);

    expect(harness.focusWidget).toHaveBeenCalledTimes(1);
    expect(find.search).not.toHaveBeenCalled();
  });

  describe("keyboard shortcut", () => {
    it("opens Find for the active pane and keeps the browser's own Find closed", () => {
      mount();

      const event = pressFind();

      expect(screen.getByTestId("pane-find")).toBeTruthy();
      expect(event.defaultPrevented).toBe(true);
    });

    it("ignores other keys and the shortcut of another platform", () => {
      mount();

      pressFind({ key: "g" });
      const mac = pressFind({ ctrlKey: false, metaKey: true });

      expect(screen.queryByTestId("pane-find")).toBeNull();
      expect(mac.defaultPrevented).toBe(false);
    });

    it("leaves the shortcut alone while a dialog or menu is open", () => {
      mount();
      harness.overlayOpen = true;

      const event = pressFind();

      expect(screen.queryByTestId("pane-find")).toBeNull();
      expect(event.defaultPrevented).toBe(false);
    });

    it("leaves the shortcut alone during IME composition or when already handled", () => {
      mount();

      pressFind({ isComposing: true });
      const handled = new KeyboardEvent("keydown", {
        key: "f",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      handled.preventDefault();
      act(() => {
        document.dispatchEvent(handled);
      });

      expect(screen.queryByTestId("pane-find")).toBeNull();
    });

    it("does not respond for an inactive pane, a renderer without search, or after unmount", () => {
      const pane = mount({ active: false });
      expect(pressFind().defaultPrevented).toBe(false);

      pane.setActive(true);
      pane.unmount();
      expect(pressFind().defaultPrevented).toBe(false);

      mount({ withFind: false });
      expect(pressFind().defaultPrevented).toBe(false);
      expect(screen.queryByTestId("pane-find")).toBeNull();
    });
  });
});
