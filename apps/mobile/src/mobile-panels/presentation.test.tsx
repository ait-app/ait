// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { View } from "react-native";
import { usePanelStore, type MobilePanelView } from "@/stores/panel-store";

const WIDTH = 300;

const h = vi.hoisted(() => ({
  web: true,
  position: { value: 0 },
  active: "agent" as string,
  detector: null as unknown,
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {} },
}));
vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: (props: { children: ReactNode; gesture: unknown; touchAction: string }) => {
    h.detector = { gesture: props.gesture, touchAction: props.touchAction };
    return <>{props.children}</>;
  },
}));
vi.mock("react-native-reanimated", async () => {
  const { View } = await import("react-native");
  return {
    default: { View },
    // Evaluates the worklet once per render, against the current shared position.
    useAnimatedStyle: (style: () => object) => style(),
  };
});
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  get isWeb() {
    return h.web;
  },
}));
vi.mock("@/desktop/desktop-window", () => ({
  WindowChromeRootRegion: (props: { children: ReactNode; corners: string }) => (
    <div data-testid="chrome-region" data-corners={props.corners}>
      {props.children}
    </div>
  ),
}));
vi.mock("./provider", () => ({
  useMobilePanelsRuntime: () => ({ position: h.position, windowWidth: 300 }),
  useIsMobilePanelActive: (panel: string) => h.active === panel,
}));

const { MobilePanelOverlay } = await import("./presentation");

const closeGesture = { name: "close" } as never;

function overlay(panel: Exclude<MobilePanelView, "agent">, panelStyle?: object) {
  return (
    <MobilePanelOverlay panel={panel} closeGesture={closeGesture} panelStyle={panelStyle}>
      <span data-testid="content">content</span>
    </MobilePanelOverlay>
  );
}

function host(panel: string): HTMLElement {
  return document.getElementById(`${panel}-gesture-host`) as HTMLElement;
}

/** The animated container that is shown or hidden as the panel slides in. */
function slidingLayer(panel: string): HTMLElement {
  return host(panel).firstElementChild as HTMLElement;
}

/** The view that carries the panel's width and slide transform. */
function panelView(): HTMLElement {
  return screen.getByTestId("chrome-region").parentElement as HTMLElement;
}

/** How an element treats touches, read the way react-native-web encodes `pointerEvents`. */
function pointerEvents(element: Element): string | undefined {
  return [...element.classList].find((name) => name.includes("pointerEvents"));
}

/** The encoding react-native-web gives a plain View with the given `pointerEvents`. */
function pointerEventsOf(mode: "auto" | "none" | "box-none"): string | undefined {
  const reference = render(<View pointerEvents={mode} testID={`reference-${mode}`} />);
  const encoded = pointerEvents(reference.getByTestId(`reference-${mode}`));
  reference.unmount();
  return encoded;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.web = true;
  h.position = { value: 0 };
  h.active = "agent";
  h.detector = null;
  usePanelStore.setState({ mobilePanel: { target: "agent", revision: 0 } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MobilePanelOverlay", () => {
  it("attaches the close gesture to an always-mounted host, allowing vertical scroll", () => {
    render(overlay("agent-list"));

    expect(h.detector).toEqual({ gesture: closeGesture, touchAction: "pan-y" });
    expect(host("agent-list")).not.toBeNull();
    expect(screen.getByTestId("content")).toBeTruthy();
    expect(screen.getByTestId("chrome-region").getAttribute("data-corners")).toBe("both");
  });

  it("keeps a closed left panel off-screen, hidden and out of the way of touches", () => {
    render(overlay("agent-list"));

    expect(slidingLayer("agent-list").style.display).toBe("none");
    expect(panelView().style.transform).toBe(`translateX(-${WIDTH}px)`);
    expect(panelView().style.width).toBe(`${WIDTH}px`);
    expect(pointerEvents(host("agent-list"))).toBe(pointerEventsOf("none"));
    expect(screen.queryByTestId("agent-list-backdrop")).toBeNull();
  });

  it("shows an open left panel in place over a dimmed backdrop", () => {
    h.position = { value: -1 };
    h.active = "agent-list";
    render(overlay("agent-list"));

    const backdrop = screen.getByTestId("agent-list-backdrop");
    expect(slidingLayer("agent-list").style.display).toBe("flex");
    expect(panelView().style.transform).toBe("translateX(0px)");
    expect(pointerEvents(host("agent-list"))).toBe(pointerEventsOf("auto"));
    expect((backdrop.firstElementChild as HTMLElement).style.opacity).toBe("1");
  });

  it("tracks a drag part of the way open", () => {
    h.position = { value: -0.5 };
    render(overlay("agent-list"));

    expect(slidingLayer("agent-list").style.display).toBe("flex");
    expect(panelView().style.transform).toBe(`translateX(-${WIDTH / 2}px)`);
  });

  it("slides the right panel in from the other side", () => {
    const closed = render(overlay("file-explorer"));
    expect(slidingLayer("file-explorer").style.display).toBe("none");
    expect(panelView().style.transform).toBe(`translateX(${WIDTH}px)`);
    closed.unmount();

    h.position = { value: 1 };
    h.active = "file-explorer";
    render(overlay("file-explorer"));

    expect(slidingLayer("file-explorer").style.display).toBe("flex");
    expect(panelView().style.transform).toBe("translateX(0px)");
    expect(screen.getByTestId("file-explorer-backdrop")).toBeTruthy();
  });

  it("does not show the left panel while the right one is open", () => {
    h.position = { value: 1 };
    h.active = "file-explorer";
    render(overlay("agent-list"));

    expect(slidingLayer("agent-list").style.display).toBe("none");
    expect(screen.queryByTestId("agent-list-backdrop")).toBeNull();
  });

  it("returns to the agent when the backdrop is pressed", () => {
    usePanelStore.setState({ mobilePanel: { target: "agent-list", revision: 1 } });
    h.position = { value: -1 };
    h.active = "agent-list";
    render(overlay("agent-list"));

    act(() => {
      fireEvent.click(screen.getByTestId("agent-list-backdrop"));
    });

    expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
  });

  it("applies the caller's panel style on top of its own", () => {
    render(overlay("agent-list", { backgroundColor: "rgb(1, 2, 3)" }));

    expect(panelView().style.backgroundColor).toBe("rgb(1, 2, 3)");
    expect(panelView().style.width).toBe(`${WIDTH}px`);
  });

  it("lets touches fall through the host on native, where it must stay mounted", () => {
    h.web = false;
    render(overlay("agent-list"));

    expect(pointerEvents(host("agent-list"))).toBe(pointerEventsOf("box-none"));
    expect(pointerEventsOf("box-none")).not.toBe(pointerEventsOf("none"));
  });
});
