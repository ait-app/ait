/** @vitest-environment jsdom */
import React, { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Text, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { Combobox, type ComboboxOption, type ComboboxProps } from "./combobox";

vi.mock("@/constants/platform", () => ({ isWeb: true, isNative: false }));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => false,
  getIsElectronRuntimeMac: () => false,
  WORKSPACE_SECONDARY_HEADER_HEIGHT: 36,
}));

const OPTIONS: ComboboxOption[] = [
  { id: "main", label: "main" },
  { id: "develop", label: "develop", description: "integration branch" },
  { id: "release", label: "release/2026" },
];

const onSelect = vi.fn();
const onOpenChange = vi.fn();
const onSearchQueryChange = vi.fn();

function Picker(props: Partial<ComboboxProps>) {
  const anchorRef = useRef<View>(null);
  const [open, setOpen] = useState(true);
  return (
    <>
      <View ref={anchorRef} testID="anchor" />
      <Combobox
        options={OPTIONS}
        value="develop"
        onSelect={onSelect}
        onSearchQueryChange={onSearchQueryChange}
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next);
          setOpen(next);
        }}
        searchPlaceholder="Find a branch"
        anchorRef={anchorRef}
        {...props}
      />
    </>
  );
}

function popover(): HTMLElement | null {
  return screen.queryByTestId("combobox-desktop-container");
}

function search(): HTMLInputElement {
  return screen.getByPlaceholderText("Find a branch") as HTMLInputElement;
}

function type(text: string) {
  fireEvent.change(search(), { target: { value: text } });
}

function press(key: string) {
  act(() => {
    search().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

/** The labels of the options listed, in order. */
function listed(): string[] {
  return OPTIONS.map((option) => option.label).filter(
    (label) => popover()?.textContent?.includes(label) ?? false,
  );
}

/** The option the keyboard would select: the one row carrying the active background. */
function activeOption(): string | undefined {
  return OPTIONS.map((option) => option.label).find((label) => {
    const row = screen.queryByText(label)?.closest<HTMLElement>('[role="button"], [tabindex="0"]');
    return row ? row.style.backgroundColor !== "" : false;
  });
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("Combobox on desktop", () => {
  it("lists every option in a dialog while open, and nothing once closed", () => {
    const { rerender } = render(<Picker />);

    expect(popover()?.getAttribute("role")).toBe("dialog");
    expect(listed()).toEqual(["main", "develop", "release/2026"]);
    expect(popover()?.textContent).toContain("integration branch");

    rerender(<Picker open={false} />);
    expect(popover()).toBeNull();
  });

  it("narrows the list as the user types and reports each query", () => {
    render(<Picker />);

    type("rel");

    expect(listed()).toEqual(["release/2026"]);
    expect(onSearchQueryChange).toHaveBeenLastCalledWith("rel");
  });

  it("says when no option matches, in the caller's words when given", () => {
    render(<Picker />);
    type("zzz");
    expect(screen.getByTestId("combobox-empty-text").textContent).toBe(
      i18n.t("common.empty.noOptionsMatchSearch"),
    );
    cleanup();

    render(<Picker emptyText="No such branch" />);
    type("zzz");
    expect(screen.getByTestId("combobox-empty-text").textContent).toBe("No such branch");
  });

  it("selects the pressed option and closes", () => {
    render(<Picker />);

    fireEvent.click(screen.getByText("main"));

    expect(onSelect).toHaveBeenCalledExactlyOnceWith("main");
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(popover()).toBeNull();
  });

  it("stays open after a selection in multi-select mode", () => {
    render(<Picker keepOpenOnSelect />);

    fireEvent.click(screen.getByText("main"));

    expect(onSelect).toHaveBeenCalledExactlyOnceWith("main");
    expect(popover()).not.toBeNull();
  });

  it("starts the keyboard on the current value and moves it with the arrow keys", () => {
    render(<Picker />);
    expect(activeOption()).toBe("develop");

    press("ArrowDown");
    expect(activeOption()).toBe("release/2026");

    press("ArrowUp");
    press("ArrowUp");
    expect(activeOption()).toBe("main");
  });

  it("selects the active option on Enter", () => {
    render(<Picker />);

    press("ArrowDown");
    press("Enter");

    expect(onSelect).toHaveBeenCalledExactlyOnceWith("release");
    expect(popover()).toBeNull();
  });

  it("selects the best match on Enter after a search", () => {
    render(<Picker />);

    type("mai");
    press("Enter");

    expect(onSelect).toHaveBeenCalledExactlyOnceWith("main");
  });

  it("does nothing on Enter when no option matches", () => {
    render(<Picker />);

    type("zzz");
    press("Enter");

    expect(onSelect).not.toHaveBeenCalled();
    expect(popover()).not.toBeNull();
  });

  it("closes on Escape and clears the search for the next open", () => {
    render(<Picker />);
    type("rel");

    press("Escape");

    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(onSearchQueryChange).toHaveBeenLastCalledWith("");
    expect(popover()).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("leaves other keys to the search input", () => {
    render(<Picker />);

    press("a");
    press("Tab");

    expect(popover()).not.toBeNull();
    expect(activeOption()).toBe("develop");
  });

  it("moves the highlight back to the selected option when the options change", () => {
    const { rerender } = render(<Picker />);
    press("ArrowUp");
    expect(activeOption()).toBe("main");

    rerender(<Picker options={OPTIONS.filter((option) => option.id !== "release")} />);

    expect(activeOption()).toBe("develop");
  });

  it("can keep the highlight's position as options are removed under it", () => {
    const { rerender } = render(<Picker keepActiveIndexOnOptionsChange />);
    press("ArrowUp");
    expect(activeOption()).toBe("main");

    // The row that takes the removed one's place is highlighted, even when the value moves too.
    const [main, develop, release] = OPTIONS;
    rerender(
      <Picker keepActiveIndexOnOptionsChange options={[develop, release]} value="release" />,
    );
    expect(activeOption()).toBe("develop");

    press("ArrowDown");
    rerender(<Picker keepActiveIndexOnOptionsChange options={[develop]} value="release" />);
    expect(activeOption()).toBe("develop");

    // A new query still starts from its best match, and an empty list highlights nothing.
    rerender(<Picker keepActiveIndexOnOptionsChange options={[main, develop, release]} />);
    type("rel");
    expect(activeOption()).toBe("release/2026");
    rerender(<Picker keepActiveIndexOnOptionsChange options={[main, develop]} />);
    expect(activeOption()).toBeUndefined();
  });

  it("offers the caller every key besides its own, with the highlighted option", () => {
    const onDesktopKeyDown = vi.fn((event: KeyboardEvent) => event.key === "Delete");
    const appShortcut = vi.fn();
    render(<Picker onDesktopKeyDown={onDesktopKeyDown} />);
    // App-wide shortcuts listen on the window after the popover has taken its turn.
    window.addEventListener("keydown", appShortcut, true);
    try {
      press("ArrowDown");
      expect(onDesktopKeyDown).not.toHaveBeenCalled();

      press("Delete");
      expect(onDesktopKeyDown).toHaveBeenLastCalledWith(expect.any(KeyboardEvent), OPTIONS[2]);
      expect(appShortcut).not.toHaveBeenCalled();

      press("a");
      expect(appShortcut).toHaveBeenCalledOnce();
      expect(popover()).not.toBeNull();

      type("zzz");
      press("Delete");
      expect(onDesktopKeyDown).toHaveBeenLastCalledWith(expect.any(KeyboardEvent), null);
    } finally {
      window.removeEventListener("keydown", appShortcut, true);
    }
  });

  it("hides the search box when the list is not searchable", () => {
    render(<Picker searchable={false} />);

    expect(screen.queryByPlaceholderText("Find a branch")).toBeNull();
    expect(listed()).toEqual(["main", "develop", "release/2026"]);
  });

  it("lets the caller draw each option, telling it which is selected and which is active", () => {
    render(
      <Picker
        renderOption={({ option, selected, active, onPress }) => (
          <button type="button" onClick={onPress}>
            {`${option.label}${selected ? " (current)" : ""}${active ? " (active)" : ""}`}
          </button>
        )}
      />,
    );

    expect(screen.getByText("develop (current) (active)")).toBeTruthy();
    press("ArrowDown");
    expect(screen.getByText("release/2026 (active)")).toBeTruthy();

    fireEvent.click(screen.getByText("main"));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("main");
  });

  it("shows the caller's own content and footer in place of the option list", () => {
    render(
      <Picker footer={<Text>3 branches</Text>} desktopChildrenScrollEnabled={false}>
        <Text>custom body</Text>
      </Picker>,
    );

    expect(popover()?.textContent).toBe("custom body3 branches");
    expect(screen.queryByPlaceholderText("Find a branch")).toBeNull();
    cleanup();

    render(
      <Picker>
        <Text>scrolling body</Text>
      </Picker>,
    );
    expect(popover()?.textContent).toBe("scrolling body");
  });

  it("opens and closes on its own when the caller does not control it", () => {
    function Uncontrolled() {
      const anchorRef = useRef<View>(null);
      return <Combobox options={OPTIONS} value="" onSelect={onSelect} anchorRef={anchorRef} />;
    }
    render(<Uncontrolled />);

    expect(popover()).toBeNull();
  });
});
