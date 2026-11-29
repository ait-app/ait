// @vitest-environment jsdom
import React, { createRef, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { PaneFindHandle, PaneFindProps } from "./index";

const h = vi.hoisted(() => ({ web: true, compact: false }));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/ui/button", () => ({
  Button: (props: {
    children: ReactNode;
    disabled?: boolean;
    onPress: () => void;
    size: string;
  }) => (
    <button type="button" disabled={props.disabled} data-size={props.size} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));
vi.mock("@/components/ui/pane-content-toolbar", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/pane-content-toolbar")>()),
  ToolbarButton: (props: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
    "aria-expanded"?: boolean;
  }) => (
    <button
      type="button"
      aria-label={props.label}
      aria-expanded={props["aria-expanded"]}
      disabled={props.disabled}
      onClick={props.onPress}
    />
  ),
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => h.compact,
}));
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  get isWeb() {
    return h.web;
  },
}));

const { PaneFind, findShortcutPlatform } = await import("./index");

type Handlers = {
  [Key in "onQueryChange" | "onNext" | "onPrevious" | "onClose"]: Mock<PaneFindProps[Key]>;
};
type ReplaceHandlers = {
  [Key in "onChange" | "onReplace" | "onReplaceAll"]: Mock<
    NonNullable<PaneFindProps["replace"]>[Key]
  >;
};

let handlers: Handlers;
let replaceHandlers: ReplaceHandlers;

function widget(overrides: Partial<PaneFindProps> = {}, ref?: React.Ref<PaneFindHandle>) {
  return (
    <PaneFind ref={ref} query="alpha" status="1 of 3" canNavigate {...handlers} {...overrides} />
  );
}

function replace(value = "omega"): NonNullable<PaneFindProps["replace"]> {
  return { value, ...replaceHandlers };
}

function queryInput(): HTMLInputElement {
  return screen.getByLabelText("paneFind.placeholder") as HTMLInputElement;
}

function replacementInput(): HTMLInputElement {
  return screen.getByLabelText("paneFind.replaceWith") as HTMLInputElement;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.web = true;
  h.compact = false;
  handlers = {
    onQueryChange: vi.fn<PaneFindProps["onQueryChange"]>(),
    onNext: vi.fn<PaneFindProps["onNext"]>(),
    onPrevious: vi.fn<PaneFindProps["onPrevious"]>(),
    onClose: vi.fn<PaneFindProps["onClose"]>(),
  };
  replaceHandlers = {
    onChange: vi.fn<NonNullable<PaneFindProps["replace"]>["onChange"]>(),
    onReplace: vi.fn<NonNullable<PaneFindProps["replace"]>["onReplace"]>(),
    onReplaceAll: vi.fn<NonNullable<PaneFindProps["replace"]>["onReplaceAll"]>(),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("findShortcutPlatform", () => {
  it("judges the shortcut as a non-Mac platform outside macOS", () => {
    expect(findShortcutPlatform()).toEqual({ isMac: false });
  });
});

describe("PaneFind query", () => {
  it("opens focused on the query with the match status beside it", () => {
    render(widget());

    expect(queryInput().value).toBe("alpha");
    expect(document.activeElement).toBe(queryInput());
    expect(screen.getByRole("status").textContent).toBe("1 of 3");
    expect(screen.getByLabelText("paneFind.title")).toBeTruthy();
  });

  it("reports what is typed", () => {
    render(widget());

    fireEvent.change(queryInput(), { target: { value: "alphabet" } });

    expect(handlers.onQueryChange).toHaveBeenCalledWith("alphabet");
  });

  it("takes a query set from outside without echoing it back", () => {
    const view = render(widget());

    view.rerender(widget({ query: "beta" }));

    expect(queryInput().value).toBe("beta");
    expect(handlers.onQueryChange).not.toHaveBeenCalled();
  });

  it("steps to the next match on Enter and the previous on Shift+Enter", () => {
    render(widget());

    fireEvent.keyDown(queryInput(), { key: "Enter" });
    expect(handlers.onNext).toHaveBeenCalledTimes(1);
    expect(handlers.onPrevious).not.toHaveBeenCalled();

    fireEvent.keyDown(queryInput(), { key: "Enter", shiftKey: true });
    expect(handlers.onPrevious).toHaveBeenCalledTimes(1);
    expect(handlers.onNext).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape", () => {
    render(widget());

    fireEvent.keyDown(queryInput(), { key: "Escape" });

    expect(handlers.onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves Enter and Escape to an IME that is still composing", () => {
    render(widget());

    fireEvent.keyDown(queryInput(), { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(queryInput(), { key: "Escape", keyCode: 229 });

    expect(handlers.onNext).not.toHaveBeenCalled();
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  it("ignores other keys", () => {
    render(widget());

    fireEvent.keyDown(queryInput(), { key: "a" });

    expect(handlers.onNext).not.toHaveBeenCalled();
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  it("selects the whole query on the Find shortcut instead of letting it escape the field", () => {
    render(widget());
    queryInput().setSelectionRange(5, 5);

    const allowed = fireEvent.keyDown(queryInput(), { key: "f", ctrlKey: true });

    expect(allowed).toBe(false);
    expect(queryInput().selectionStart).toBe(0);
    expect(queryInput().selectionEnd).toBe(5);
    expect(handlers.onNext).not.toHaveBeenCalled();
  });

  it("focuses and selects the query when its owner asks", () => {
    const ref = createRef<PaneFindHandle>();
    render(widget({}, ref));
    queryInput().blur();
    queryInput().setSelectionRange(2, 2);

    act(() => ref.current!.focus());

    expect(document.activeElement).toBe(queryInput());
    expect(queryInput().selectionStart).toBe(0);
    expect(queryInput().selectionEnd).toBe(5);
  });
});

describe("PaneFind navigation controls", () => {
  it("steps and closes from the buttons", () => {
    render(widget());

    fireEvent.click(screen.getByLabelText("paneFind.previous"));
    fireEvent.click(screen.getByLabelText("paneFind.next"));
    fireEvent.click(screen.getByLabelText("paneFind.close"));

    expect(handlers.onPrevious).toHaveBeenCalledTimes(1);
    expect(handlers.onNext).toHaveBeenCalledTimes(1);
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
  });

  it("disables stepping while there is nothing to step through, but never closing", () => {
    render(widget({ canNavigate: false, status: "No matches" }));

    expect((screen.getByLabelText("paneFind.previous") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("paneFind.next") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("paneFind.close") as HTMLButtonElement).disabled).toBe(false);
  });

  it("closes on Escape from any control inside the widget on web", () => {
    render(widget());

    fireEvent.keyDown(screen.getByLabelText("paneFind.next"), { key: "Escape" });

    expect(handlers.onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(screen.getByLabelText("paneFind.next"), { key: "Escape", keyCode: 229 });
    fireEvent.keyDown(screen.getByLabelText("paneFind.next"), { key: "Tab" });

    expect(handlers.onClose).toHaveBeenCalledTimes(1);
  });

  it("has no widget-wide Escape handling on native", () => {
    h.web = false;
    render(widget());

    fireEvent.keyDown(screen.getByLabelText("paneFind.next"), { key: "Escape" });

    expect(handlers.onClose).not.toHaveBeenCalled();
  });
});

describe("PaneFind replace", () => {
  it("offers no replace row for content that cannot be replaced", () => {
    render(widget());

    expect(screen.queryByLabelText("paneFind.toggleReplace")).toBeNull();
    expect(screen.queryByLabelText("paneFind.replaceWith")).toBeNull();
  });

  it("keeps the replace row collapsed until asked for, then toggles it", () => {
    render(widget({ replace: replace() }));
    const toggle = screen.getByLabelText("paneFind.toggleReplace");

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByLabelText("paneFind.replaceWith")).toBeNull();

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(replacementInput().value).toBe("omega");
    expect(document.activeElement).toBe(queryInput());

    fireEvent.click(toggle);
    expect(screen.queryByLabelText("paneFind.replaceWith")).toBeNull();
  });

  it("reports the typed replacement and runs replace and replace all", () => {
    render(widget({ replace: replace() }));
    fireEvent.click(screen.getByLabelText("paneFind.toggleReplace"));

    fireEvent.change(replacementInput(), { target: { value: "omega!" } });
    fireEvent.click(screen.getByText("paneFind.replace"));
    fireEvent.click(screen.getByText("paneFind.replaceAll"));

    expect(replaceHandlers.onChange).toHaveBeenCalledWith("omega!");
    expect(replaceHandlers.onReplace).toHaveBeenCalledTimes(1);
    expect(replaceHandlers.onReplaceAll).toHaveBeenCalledTimes(1);
  });

  it("takes a replacement set from outside", () => {
    const view = render(widget({ replace: replace() }));
    fireEvent.click(screen.getByLabelText("paneFind.toggleReplace"));

    view.rerender(widget({ replace: replace("sigma") }));

    expect(replacementInput().value).toBe("sigma");
    expect(replaceHandlers.onChange).not.toHaveBeenCalled();
  });

  it("disables replacing while nothing matches", () => {
    render(widget({ canNavigate: false, replace: replace() }));
    fireEvent.click(screen.getByLabelText("paneFind.toggleReplace"));

    expect((screen.getByText("paneFind.replace") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText("paneFind.replaceAll") as HTMLButtonElement).disabled).toBe(true);
  });

  it("steps and closes from the replacement field's keys too", () => {
    render(widget({ replace: replace() }));
    fireEvent.click(screen.getByLabelText("paneFind.toggleReplace"));

    fireEvent.keyDown(replacementInput(), { key: "Enter" });
    fireEvent.keyDown(replacementInput(), { key: "Escape" });

    expect(handlers.onNext).toHaveBeenCalledTimes(1);
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
  });

  it("sizes the replace actions up with the rest of the chrome on a compact screen", () => {
    h.compact = true;
    render(widget({ replace: replace() }));
    fireEvent.click(screen.getByLabelText("paneFind.toggleReplace"));

    expect(screen.getByText("paneFind.replace").getAttribute("data-size")).toBe("sm");
  });

  it("uses the tighter action size on a regular screen", () => {
    render(widget({ replace: replace() }));
    fireEvent.click(screen.getByLabelText("paneFind.toggleReplace"));

    expect(screen.getByText("paneFind.replace").getAttribute("data-size")).toBe("xs");
  });
});
