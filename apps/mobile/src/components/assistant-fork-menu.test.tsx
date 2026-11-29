/** @vitest-environment jsdom */
import { createContext, useContext, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { AssistantForkMenu } from "@/components/assistant-fork-menu";

// A menu whose content is inline while open, so the test can pick an item and try to close it.
vi.mock("@/components/ui/dropdown-menu", () => {
  const MenuContext = createContext<{ open: boolean; onOpenChange: (open: boolean) => void }>({
    open: false,
    onOpenChange: () => {},
  });
  return {
    DropdownMenu: ({
      open,
      onOpenChange,
      children,
    }: {
      open: boolean;
      onOpenChange: (open: boolean) => void;
      children: ReactNode;
    }) => <MenuContext.Provider value={{ open, onOpenChange }}>{children}</MenuContext.Provider>,
    DropdownMenuTrigger: ({
      accessibilityLabel,
      disabled,
      testID,
      style,
      children,
    }: {
      accessibilityLabel: string;
      disabled: boolean;
      testID: string;
      style: () => Array<{ opacity?: number } | null>;
      children: (state: { hovered: boolean; open: boolean }) => ReactNode;
    }) => {
      const menu = useContext(MenuContext);
      const opacity = style().find((part) => part?.opacity !== undefined)?.opacity ?? 1;
      return (
        <button
          aria-label={accessibilityLabel}
          disabled={disabled}
          data-testid={testID}
          data-opacity={opacity}
          onClick={() => menu.onOpenChange(!menu.open)}
        >
          {children({ hovered: false, open: menu.open })}
        </button>
      );
    },
    DropdownMenuContent: ({ children, testID }: { children: ReactNode; testID: string }) => {
      const menu = useContext(MenuContext);
      if (!menu.open) return null;
      return (
        <div data-testid={testID}>
          <button onClick={() => menu.onOpenChange(false)}>press outside</button>
          {children}
        </div>
      );
    },
    DropdownMenuItem: ({
      children,
      disabled,
      onSelect,
      status,
      testID,
    }: {
      children: ReactNode;
      disabled: boolean;
      onSelect: () => Promise<void>;
      status?: string;
      testID: string;
    }) => (
      <button
        disabled={disabled}
        data-status={status ?? ""}
        data-testid={testID}
        // The fork's own failure is reported by its caller; the menu only has to settle.
        onClick={() => void onSelect().catch(() => {})}
      >
        {children}
      </button>
    ),
  };
});
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: ReactNode }) => children,
  TooltipContent: ({ children }: { children: ReactNode }) => <span role="tooltip">{children}</span>,
}));

function deferred() {
  let resolve: () => void = () => {};
  let reject: (cause: unknown) => void = () => {};
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function button(testId: string): HTMLButtonElement {
  return screen.getByTestId(testId) as HTMLButtonElement;
}

afterEach(cleanup);

describe("assistant fork menu", () => {
  it("offers a fork into a new tab or a new workspace", () => {
    const onFork = vi.fn();
    render(<AssistantForkMenu onFork={onFork} />);
    const trigger = button("assistant-fork-menu-trigger");
    expect(trigger.getAttribute("aria-label")).toBe("Fork chat from here");
    expect(screen.getByRole("tooltip").textContent).toBe("Fork chat from here");
    expect(screen.queryByTestId("assistant-fork-menu-content")).toBeNull();
    fireEvent.click(trigger);
    expect(button("assistant-fork-menu-new-tab").textContent).toBe("Fork in a new tab");
    expect(button("assistant-fork-menu-new-workspace").textContent).toBe("Fork in a new workspace");
    fireEvent.click(screen.getByText("press outside"));
    expect(screen.queryByTestId("assistant-fork-menu-content")).toBeNull();
    expect(onFork).not.toHaveBeenCalled();
  });

  it.each([
    ["new-tab", "tab", "new-workspace"],
    ["new-workspace", "workspace", "new-tab"],
  ] as const)(
    "stays open and locked while the %s fork runs, then closes",
    async (chosen, target, other) => {
      const fork = deferred();
      const onFork = vi.fn(() => fork.promise);
      render(<AssistantForkMenu onFork={onFork} testID="fork" />);
      fireEvent.click(button("fork-trigger"));
      fireEvent.click(button(`fork-${chosen}`));
      expect(onFork).toHaveBeenCalledWith(target);
      expect(button(`fork-${chosen}`).dataset.status).toBe("pending");
      expect(button(`fork-${chosen}`).disabled).toBe(false);
      expect(button(`fork-${other}`).disabled).toBe(true);
      expect(button(`fork-${other}`).dataset.status).toBe("");
      expect(button("fork-trigger").disabled).toBe(true);
      expect(button("fork-trigger").dataset.opacity).toBe("0.5");

      // Neither a second choice nor a press outside interrupts the fork in flight.
      fireEvent.click(button(`fork-${chosen}`));
      fireEvent.click(screen.getByText("press outside"));
      expect(onFork).toHaveBeenCalledOnce();
      expect(screen.getByTestId("fork-content")).toBeTruthy();

      await act(async () => fork.resolve());
      expect(screen.queryByTestId("fork-content")).toBeNull();
      expect(button("fork-trigger").disabled).toBe(false);
      expect(button("fork-trigger").dataset.opacity).toBe("1");
    },
  );

  it("unlocks and closes when the fork fails", async () => {
    const fork = deferred();
    const onFork = vi.fn(() => fork.promise);
    render(<AssistantForkMenu onFork={onFork} />);
    fireEvent.click(button("assistant-fork-menu-trigger"));
    fireEvent.click(button("assistant-fork-menu-new-tab"));
    await act(async () => fork.reject(new Error("agent is busy")));
    expect(screen.queryByTestId("assistant-fork-menu-content")).toBeNull();
    expect(button("assistant-fork-menu-trigger").disabled).toBe(false);
    fireEvent.click(button("assistant-fork-menu-trigger"));
    expect(button("assistant-fork-menu-new-tab").dataset.status).toBe("");
    expect(button("assistant-fork-menu-new-workspace").disabled).toBe(false);
  });
});
