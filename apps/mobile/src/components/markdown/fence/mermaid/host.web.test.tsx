// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { StyleProp, ViewStyle } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { MermaidFenceHost } from "./host.web";

interface ViewportProps {
  children: ReactNode;
  actions?: { label: string; onPress: () => void; testID?: string }[];
  contentSize: { width: number; height: number };
  onPressOutsideContent?: () => void;
  style?: StyleProp<ViewStyle>;
  testID: string;
  wheelActivation: string;
}

// The viewport has its own tests; this one shows what it was asked to present.
vi.mock("@/components/zoomable-viewport", async () => {
  const { StyleSheet } = await import("react-native");
  return {
    ZoomableViewport: (props: ViewportProps) => {
      const style = StyleSheet.flatten(props.style) ?? {};
      return (
        <div
          data-height={style.height}
          data-measuring={String(style.opacity === 0)}
          data-size={`${props.contentSize.width}x${props.contentSize.height}`}
          data-testid={props.testID}
          data-wheel={props.wheelActivation}
        >
          {(props.actions ?? []).map((action) => (
            <button key={action.label} data-testid={action.testID} onClick={action.onPress}>
              {action.label}
            </button>
          ))}
          {props.onPressOutsideContent ? (
            <button data-testid={`${props.testID}-outside`} onClick={props.onPressOutsideContent}>
              outside
            </button>
          ) : null}
          {props.children}
        </div>
      );
    },
  };
});
vi.mock("@/components/highlighted-code-block", () => ({
  HighlightedCodeBlock: ({ code }: { code: string }) => <pre data-testid="source">{code}</pre>,
}));
vi.mock("@/desktop/desktop-window", () => ({
  WindowChromeRootRegion: ({ children }: { children: ReactNode }) => children,
}));

const textStyle = { backgroundColor: "#eee", padding: 12, borderRadius: 8 };
const inheritedStyles = { color: "#111" };

function mount(code: string, phase: "streaming" | "complete" = "complete") {
  return render(
    <MermaidFenceHost
      code={code}
      phase={phase}
      inheritedStyles={inheritedStyles}
      textStyle={textStyle}
    />,
  );
}

function frames(): HTMLIFrameElement[] {
  return Array.from(document.querySelectorAll("iframe"));
}

/** A message as the sandboxed runtime in `frame` would post it to the app window. */
function post(frame: HTMLIFrameElement, data: unknown, source: unknown = frame.contentWindow) {
  const event = new MessageEvent("message", { data });
  Object.defineProperty(event, "source", { value: source });
  act(() => {
    window.dispatchEvent(event);
  });
}

function watch(frame: HTMLIFrameElement) {
  return vi.spyOn(frame.contentWindow as Window, "postMessage").mockImplementation(() => {});
}

function rendered(code: string, size: { height: number; width: number }, revision = 1) {
  return { type: "rendered", revision, source: code, colorScheme: "light", ...size };
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("web Mermaid fence", () => {
  it("renders in a sandboxed, inert frame and shows the source until the diagram arrives", () => {
    const code = "graph TD\nweb-->source\n";
    mount(code);
    const [frame] = frames();
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.hasAttribute("inert")).toBe(true);
    expect(frame.getAttribute("srcdoc")).toContain("default-src 'none'");
    expect(screen.getByTestId("source").textContent).toBe(code);
    expect(screen.getByTestId("mermaid-viewport").getAttribute("data-measuring")).toBe("true");

    const sent = watch(frame);
    // Messages from any other window are not the runtime's.
    post(frame, { type: "bridgeReady" }, window);
    expect(sent).not.toHaveBeenCalled();
    post(frame, "not a runtime message");
    expect(sent).not.toHaveBeenCalled();

    post(frame, { type: "bridgeReady" });
    expect(sent).toHaveBeenCalledWith(
      { type: "render", revision: 1, source: code, colorScheme: "light", interactive: false },
      "*",
    );

    post(frame, rendered(code, { height: 180, width: 320 }));
    expect(screen.queryByTestId("source")).toBeNull();
    const viewport = screen.getByTestId("mermaid-viewport");
    expect(viewport.getAttribute("data-measuring")).toBe("false");
    expect(viewport.getAttribute("data-size")).toBe("320x180");
    expect(viewport.getAttribute("data-height")).toBe("180");
    // Inline, the page scrolls on a plain wheel; zoom needs a modifier.
    expect(viewport.getAttribute("data-wheel")).toBe("modifier");
  });

  it("keeps the source when the diagram cannot be rendered", () => {
    const code = "graph TD\nweb-->broken\n";
    mount(code);
    const [frame] = frames();
    watch(frame);
    post(frame, { type: "bridgeReady" });
    post(frame, { type: "renderError", revision: 1 });
    expect(screen.getByTestId("source").textContent).toBe(code);
    expect(screen.getByTestId("mermaid-viewport").getAttribute("data-measuring")).toBe("true");
    expect(screen.queryByLabelText("View diagram")).toBeNull();
  });

  it("sends the next revision once the one in flight settles", () => {
    const first = "graph TD\nweb-->one\n";
    const second = "graph TD\nweb-->one\none-->two\n";
    const view = mount(first, "streaming");
    const [frame] = frames();
    const sent = watch(frame);
    post(frame, { type: "bridgeReady" });
    view.rerender(
      <MermaidFenceHost
        code={second}
        phase="streaming"
        inheritedStyles={inheritedStyles}
        textStyle={textStyle}
      />,
    );
    expect(sent).toHaveBeenCalledTimes(1);
    post(frame, rendered(first, { height: 100, width: 100 }));
    expect(sent.mock.calls.map(([message]) => (message as { source: string }).source)).toEqual([
      first,
      second,
    ]);
  });

  it("switches between the diagram and its source", () => {
    const code = "graph TD\nweb-->toggle\n";
    mount(code);
    const [frame] = frames();
    watch(frame);
    post(frame, { type: "bridgeReady" });
    post(frame, rendered(code, { height: 180, width: 320 }));

    fireEvent.click(screen.getByRole("button", { name: "View source" }));
    expect(screen.getByTestId("source").textContent).toBe(code);
    expect(screen.getByTestId("mermaid-viewport").getAttribute("data-measuring")).toBe("true");

    fireEvent.click(screen.getByLabelText("View diagram"));
    expect(screen.queryByTestId("source")).toBeNull();
    expect(screen.getByTestId("mermaid-viewport").getAttribute("data-measuring")).toBe("false");
  });

  it("opens the diagram fullscreen and closes it with its button, Escape or a click outside", () => {
    const code = "graph TD\nweb-->fullscreen\n";
    mount(code);
    const [inline] = frames();
    watch(inline);
    post(inline, { type: "bridgeReady" });
    post(inline, rendered(code, { height: 180, width: 320 }));

    const open = () => fireEvent.click(screen.getByTestId("mermaid-fullscreen"));
    const isOpen = () => screen.queryByTestId("mermaid-fullscreen-viewport") !== null;

    open();
    const viewer = screen.getByTestId("mermaid-fullscreen-viewport");
    // The size is known from the inline render before the fullscreen frame draws anything.
    expect(viewer.getAttribute("data-size")).toBe("320x180");
    expect(viewer.getAttribute("data-wheel")).toBe("always");
    expect(document.activeElement?.contains(viewer)).toBe(true);

    // The fullscreen frame renders the same source for itself.
    const fullscreenFrame = frames().find((frame) => frame !== inline) as HTMLIFrameElement;
    const sent = watch(fullscreenFrame);
    post(fullscreenFrame, { type: "bridgeReady" });
    expect(sent).toHaveBeenCalledWith(
      { type: "render", revision: 1, source: code, colorScheme: "light", interactive: false },
      "*",
    );
    post(fullscreenFrame, rendered(code, { height: 360, width: 640 }));
    expect(screen.getByTestId("mermaid-fullscreen-viewport").getAttribute("data-size")).toBe(
      "640x360",
    );

    fireEvent.click(screen.getByTestId("mermaid-fullscreen-close"));
    expect(isOpen()).toBe(false);

    open();
    fireEvent.keyDown(window, { key: "a" });
    expect(isOpen()).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(isOpen()).toBe(false);

    open();
    fireEvent.click(screen.getByTestId("mermaid-fullscreen-viewport-outside"));
    expect(isOpen()).toBe(false);
  });
});
