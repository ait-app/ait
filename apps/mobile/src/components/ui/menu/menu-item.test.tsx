/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lightTheme } from "@/styles/theme";
import {
  MenuHint,
  MenuItem,
  MenuLabel,
  menuRowContentInset,
  MenuSeparator,
  MenuTextField,
} from "./menu-item";
import { MenuRoot } from "./menu-root";

let pointerQuery: MediaQueryList;

beforeEach(() => {
  vi.stubGlobal("React", React);
  pointerQuery = Object.assign(new window.EventTarget(), {
    matches: true,
    media: "(hover: hover) and (pointer: fine)",
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
  });
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    query === pointerQuery.media
      ? pointerQuery
      : Object.assign(new window.EventTarget(), pointerQuery, { matches: false, media: query }),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderMenu() {
  const view = render(
    <MenuRoot defaultOpen>
      <MenuItem>Copy path</MenuItem>
      <MenuItem>Mark as read</MenuItem>
      <MenuItem disabled>Archive</MenuItem>
    </MenuRoot>,
  );
  const [first, second, disabled] = view.getAllByRole("menuitem");
  act(() => first.focus());
  return { first, second, disabled };
}

function background(item: HTMLElement) {
  return window.getComputedStyle(item).backgroundColor;
}

describe("MenuItem highlighting", () => {
  it("moves the first item's focus and highlight to the item under the pointer", () => {
    const { first, second } = renderMenu();
    const highlight = background(first);
    expect(background(second)).not.toBe(highlight);

    fireEvent.pointerEnter(second, { pointerType: "mouse" });

    expect(document.activeElement).toBe(second);
    expect(background(second)).toBe(highlight);
    expect(background(first)).not.toBe(highlight);
  });

  it("shows only keyboard focus with a stationary pointer, then follows pointer movement", () => {
    const { first, second } = renderMenu();
    const highlight = background(first);
    fireEvent.pointerEnter(second, { pointerType: "mouse" });

    // Menu keyboard navigation moves DOM focus without moving the pointer.
    act(() => first.focus());
    expect(background(first)).toBe(highlight);
    expect(background(second)).not.toBe(highlight);

    fireEvent.pointerMove(second);
    expect(document.activeElement).toBe(second);
    expect(background(second)).toBe(highlight);
    expect(background(first)).not.toBe(highlight);
  });

  it("does not move focus on coarse-pointer devices", () => {
    Object.assign(pointerQuery, { matches: false });
    const { first, second } = renderMenu();
    fireEvent.pointerEnter(second, { pointerType: "mouse" });
    fireEvent.pointerMove(second);
    expect(document.activeElement).toBe(first);
  });

  it("updates pointer focus behavior when pointer capability changes", () => {
    const { first, second } = renderMenu();
    act(() => {
      Object.assign(pointerQuery, { matches: false });
      pointerQuery.dispatchEvent(new Event("change"));
    });
    fireEvent.pointerMove(second);
    expect(document.activeElement).toBe(first);

    act(() => {
      Object.assign(pointerQuery, { matches: true });
      pointerQuery.dispatchEvent(new Event("change"));
    });
    fireEvent.pointerMove(second);
    expect(document.activeElement).toBe(second);
    expect(background(first)).not.toBe(background(second));
  });

  it("does not move focus to a disabled item", () => {
    const { first, disabled } = renderMenu();
    fireEvent.pointerEnter(disabled, { pointerType: "mouse" });
    fireEvent.pointerMove(disabled);
    expect(document.activeElement).toBe(first);
    expect(background(disabled)).not.toBe(background(first));
  });
});

describe("menu page furniture", () => {
  it("labels a group of rows and separates it from the next", () => {
    const view = render(
      <>
        <MenuLabel testID="label">Open with</MenuLabel>
        <MenuSeparator testID="separator" />
      </>,
    );

    expect(view.getByTestId("label").textContent).toBe("Open with");
    expect(view.getByTestId("separator").textContent).toBe("");
    expect(view.getByTestId("separator").style.height).not.toBe("");
  });

  it("shows a hint with what it says on the trailing edge, when there is something to say", () => {
    const view = render(
      <>
        <MenuHint testID="plain">3 selected</MenuHint>
        <MenuHint testID="with-trailing" trailing="12 MB" style={{ marginTop: 4 }}>
          Attachments
        </MenuHint>
        <MenuHint testID="zero" trailing={0}>
          Unread
        </MenuHint>
      </>,
    );

    expect(view.getByTestId("plain").childElementCount).toBe(1);
    expect(view.getByTestId("plain").textContent).toBe("3 selected");
    expect(view.getByTestId("with-trailing").childElementCount).toBe(2);
    expect(view.getByTestId("with-trailing").lastElementChild?.textContent).toBe("12 MB");
    expect(view.getByTestId("with-trailing").style.marginTop).toBe("4px");
    // A zero is still something to say.
    expect(view.getByTestId("zero").lastElementChild?.textContent).toBe("0");
  });

  it("starts custom page content on the same rail as a row's label", () => {
    // The fill's 4pt inset, its 1pt border and its 8pt padding.
    expect(menuRowContentInset(lightTheme)).toBe(13);
  });
});

describe("MenuTextField", () => {
  function field(view: ReturnType<typeof render>): HTMLInputElement {
    return view.getByTestId("name") as HTMLInputElement;
  }

  it("names itself by its placeholder and reports what is typed", () => {
    const onChangeText = vi.fn();
    const view = render(
      <MenuTextField onChangeText={onChangeText} placeholder="Branch name" testID="name" />,
    );

    expect(field(view).getAttribute("placeholder")).toBe("Branch name");
    expect(field(view).getAttribute("aria-label")).toBe("Branch name");

    fireEvent.change(field(view), { target: { value: "fix/login" } });
    expect(onChangeText).toHaveBeenCalledExactlyOnceWith("fix/login");
  });

  it("submits on Enter", () => {
    const onSubmitEditing = vi.fn();
    const view = render(
      <MenuTextField
        onChangeText={() => {}}
        onSubmitEditing={onSubmitEditing}
        placeholder="Branch name"
        testID="name"
      />,
    );

    fireEvent.keyDown(field(view), { key: "Enter" });

    expect(onSubmitEditing).toHaveBeenCalledOnce();
  });

  it("marks its box while the input has focus", () => {
    const view = render(
      <MenuTextField onChangeText={() => {}} placeholder="Branch name" testID="name" />,
    );
    const box = field(view).parentElement as HTMLElement;
    const resting = box.getAttribute("style");

    fireEvent.focus(field(view));
    expect(box.getAttribute("style")).not.toBe(resting);

    fireEvent.blur(field(view));
    expect(box.getAttribute("style")).toBe(resting);
  });

  it("can be shown read-only while its page is busy", () => {
    const view = render(
      <MenuTextField
        onChangeText={() => {}}
        placeholder="Branch name"
        editable={false}
        testID="name"
      />,
    );

    expect(field(view).readOnly).toBe(true);
  });
});

describe("MenuItem tooltip", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("explains the row after the pointer has rested on it, and stops when it leaves", () => {
    vi.useFakeTimers();
    // The menu focuses its first row as it opens; after pointer input that focus opens no tooltip.
    window.dispatchEvent(new MouseEvent("mousedown"));
    const view = render(
      <MenuRoot defaultOpen>
        <MenuItem tooltip="Needs a connected host">Archive</MenuItem>
      </MenuRoot>,
    );
    const item = view.getByRole("menuitem");
    expect(view.queryByText("Needs a connected host")).toBeNull();

    act(() => {
      item.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    });
    expect(view.queryByText("Needs a connected host")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(250); // virtual time
    });
    expect(view.getByText("Needs a connected host")).toBeTruthy();

    act(() => {
      item.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" }));
    });
    expect(view.queryByText("Needs a connected host")).toBeNull();
  });
});

describe("MenuItem status", () => {
  it("shows its pending and success labels, and takes no presses while showing them", () => {
    const onSelect = vi.fn();
    const view = render(
      <MenuRoot defaultOpen>
        <MenuItem status="pending" pendingLabel="Pushing…" onSelect={onSelect}>
          Push
        </MenuItem>
        <MenuItem status="success" successLabel="Pushed" onSelect={onSelect}>
          Push again
        </MenuItem>
        <MenuItem status="pending" onSelect={onSelect}>
          Fetch
        </MenuItem>
      </MenuRoot>,
    );

    const labels = view.getAllByRole("menuitem").map((item) => item.textContent);
    expect(labels).toEqual(["Pushing…", "Pushed", "Fetch"]);
    for (const item of view.getAllByRole("menuitem")) fireEvent.click(item);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
