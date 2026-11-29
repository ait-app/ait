/** @vitest-environment jsdom */
import "@/i18n/i18next";
import React from "react";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastViewport, useToastHost, type ToastApi } from "./toast-host";

const layout = vi.hoisted(() => ({ compact: false }));

vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => layout.compact,
}));
// The shared icon stub renders nothing; these name the icon and the colour it was given.
vi.mock("lucide-react-native", () => {
  const icon = (name: string) => (props: { color?: string }) => (
    <span data-icon={name} data-color={props.color} />
  );
  return {
    AlertTriangle: icon("warning"),
    CheckCircle2: icon("check"),
    Info: icon("info"),
  };
});
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-icon="spinner" />,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  layout.compact = false;
  document.getElementById("overlay-root")?.remove();
});

it("dismisses only the toast created by the returned callback", () => {
  const { result } = renderHook(useToastHost);
  let dismiss: (() => void) | void;
  act(() => {
    dismiss = result.current.api.show("Reconnecting", { variant: "loading" });
  });
  expect(result.current.toast?.content).toBe("Reconnecting");
  act(() => dismiss?.());
  expect(result.current.toast).toBeNull();

  act(() => {
    dismiss = result.current.api.show("Reconnecting", { variant: "loading" });
    result.current.api.show("Copied");
  });
  act(() => dismiss?.());
  expect(result.current.toast?.content).toBe("Copied");
});

describe("toast host state", () => {
  it("ignores empty content and keeps the current toast", () => {
    const { result } = renderHook(useToastHost);
    act(() => {
      result.current.api.show("Saved");
    });
    let dismiss: (() => void) | void = () => {};
    act(() => {
      dismiss = result.current.api.show("   ");
      result.current.api.show(null);
    });
    expect(dismiss).toBeUndefined();
    expect(result.current.toast).toMatchObject({
      content: "Saved",
      variant: "default",
      durationMs: 2200,
    });
  });

  it("keeps an explicit null duration so the toast stays until dismissed", () => {
    const { result } = renderHook(useToastHost);
    act(() => {
      result.current.api.show("Uploading", { durationMs: null, testID: "upload-toast" });
    });
    expect(result.current.toast).toMatchObject({ durationMs: null, testID: "upload-toast" });
    act(() => result.current.dismiss());
    expect(result.current.toast).toBeNull();
  });

  it("builds the copied and error toasts", () => {
    const { result } = renderHook(useToastHost);
    act(() => result.current.api.copied());
    expect(result.current.toast).toMatchObject({ content: "Copied", variant: "success" });
    expect(result.current.toast?.icon).toBeTruthy();

    act(() => result.current.api.copied("Agent ID"));
    expect(result.current.toast?.content).toContain("Agent ID");

    act(() => result.current.api.error("Could not connect"));
    expect(result.current.toast).toMatchObject({
      content: "Could not connect",
      variant: "error",
      durationMs: 3200,
    });
  });
});

describe("toast viewport", () => {
  let api: ToastApi;

  function Host({ placement }: { placement?: "app-shell" | "panel" }) {
    const host = useToastHost();
    api = host.api;
    return <ToastViewport toast={host.toast} onDismiss={host.dismiss} placement={placement} />;
  }

  function show(...args: Parameters<ToastApi["show"]>) {
    act(() => {
      api.show(...args);
    });
  }

  // React Native Web listens for the native enter/leave events, which do not bubble.
  function hover(element: HTMLElement, entering: boolean) {
    const pointer = typeof window.PointerEvent === "function";
    const type = `${pointer ? "pointer" : "mouse"}${entering ? "enter" : "leave"}`;
    const event = new MouseEvent(type);
    Object.assign(event, { pointerType: "mouse" });
    act(() => {
      element.dispatchEvent(event);
    });
  }

  function advance(ms: number) {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  it("portals the app-shell toast into the overlay root and announces it as an alert", () => {
    const view = render(<Host />);
    expect(screen.queryByTestId("app-toast")).toBeNull();

    show("Saved");
    const toast = screen.getByTestId("app-toast");
    expect(toast.getAttribute("role")).toBe("alert");
    expect(screen.getByTestId("app-toast-message").textContent).toBe("Saved");
    expect(document.getElementById("overlay-root")?.contains(toast)).toBe(true);
    expect(view.container.contains(toast)).toBe(false);
  });

  it("renders a panel toast inline, under the given test id", () => {
    const view = render(<Host placement="panel" />);
    show(<b>Rich content</b>, { testID: "panel-toast" });
    const toast = screen.getByTestId("panel-toast");
    expect(view.container.contains(toast)).toBe(true);
    expect(screen.getByTestId("app-toast-message").innerHTML).toContain("<b>Rich content</b>");
  });

  it("sits below the header, lower on compact layouts, and at the top of a panel", () => {
    const top = (element: HTMLElement) =>
      Number.parseFloat(element.parentElement?.parentElement?.style.top ?? "");

    const desktop = render(<Host />);
    show("Saved");
    const desktopTop = top(screen.getByTestId("app-toast"));
    desktop.unmount();

    layout.compact = true;
    const compact = render(<Host />);
    show("Saved");
    const compactTop = top(screen.getByTestId("app-toast"));
    compact.unmount();

    render(<Host placement="panel" />);
    show("Saved");
    const panelTop = top(screen.getByTestId("app-toast"));

    expect(desktopTop).toBeGreaterThan(panelTop);
    expect(compactTop).toBeGreaterThan(desktopTop);
  });

  it("dismisses itself after its duration", () => {
    vi.useFakeTimers();
    render(<Host />);
    show("Saved", { durationMs: 1000 });
    advance(999);
    expect(screen.getByTestId("app-toast")).toBeTruthy();
    advance(1);
    expect(screen.queryByTestId("app-toast")).toBeNull();
  });

  it("restarts the countdown when a new toast replaces the current one", () => {
    vi.useFakeTimers();
    render(<Host />);
    show("First", { durationMs: 1000 });
    advance(800);
    show("Second", { durationMs: 1000 });
    advance(800);
    expect(screen.getByTestId("app-toast-message").textContent).toBe("Second");
    advance(200);
    expect(screen.queryByTestId("app-toast")).toBeNull();
  });

  it("stays up without a duration", () => {
    vi.useFakeTimers();
    render(<Host />);
    show("Uploading", { durationMs: null, variant: "loading" });
    advance(60_000);
    expect(screen.getByTestId("app-toast")).toBeTruthy();
    // Hovering a persistent toast must not start a countdown.
    const card = screen.getByTestId("app-toast").firstElementChild as HTMLElement;
    hover(card, true);
    hover(card, false);
    advance(60_000);
    expect(screen.getByTestId("app-toast")).toBeTruthy();
  });

  it("pauses the countdown while hovered and resumes with the time that was left", () => {
    vi.useFakeTimers();
    render(<Host />);
    show("Saved", { durationMs: 1000 });
    const card = screen.getByTestId("app-toast").firstElementChild as HTMLElement;

    advance(600);
    hover(card, true);
    advance(5000);
    expect(screen.getByTestId("app-toast")).toBeTruthy();

    hover(card, false);
    advance(399);
    expect(screen.getByTestId("app-toast")).toBeTruthy();
    advance(1);
    expect(screen.queryByTestId("app-toast")).toBeNull();
  });

  it("shows the icon of each variant and prefers a custom icon", () => {
    render(<Host />);
    const icon = () => screen.getByTestId("app-toast").querySelector("[data-icon]");

    show("Plain");
    expect(icon()).toBeNull();

    const expected = [
      ["loading", "spinner"],
      ["info", "info"],
      ["success", "check"],
      ["warning", "warning"],
      ["error", "warning"],
    ] as const;
    for (const [variant, name] of expected) {
      show(variant, { variant });
      expect(icon()?.getAttribute("data-icon")).toBe(name);
    }

    show("Info", { variant: "info" });
    expect(icon()?.getAttribute("data-color")).toBe("#93c5fd");
    show("Warning", { variant: "warning" });
    expect(icon()?.getAttribute("data-color")).toBe("#f59e0b");
    show("Error", { variant: "error" });
    expect(icon()?.getAttribute("data-color")).toBe("#dc2626");

    show("Custom", { variant: "error", icon: <span data-icon="custom" /> });
    expect(icon()?.getAttribute("data-icon")).toBe("custom");
  });
});
