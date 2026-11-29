/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OverviewToolCallGroupSheet } from "./sheet";

const fixture = vi.hoisted(() => ({
  present: vi.fn(),
  dismiss: vi.fn(),
  scrollToEnd: vi.fn(),
  modalProps: null as {
    snapPoints: string[];
    enablePanDownToClose: boolean;
    onChange: (index: number) => void;
    onDismiss: () => void;
  } | null,
}));

vi.mock("react-i18next", () => {
  const translation = { t: (key: string) => key };
  return { useTranslation: () => translation };
});
// The modal host is a native presentation. This one renders its content and exposes the
// present/dismiss controller the sheet's visibility is driven through.
vi.mock("@/components/tool-call-sheet", async () => {
  const { createElement, forwardRef, useImperativeHandle } = await import("react");
  return {
    useToolCallSheetContextBridge: () => (children: ReactNode) => children,
    ToolCallSheetModal: forwardRef(function ModalStub(
      props: NonNullable<typeof fixture.modalProps> & { children: ReactNode },
      ref,
    ) {
      fixture.modalProps = props;
      useImperativeHandle(ref, () => ({ present: fixture.present, dismiss: fixture.dismiss }), []);
      return createElement("div", { "data-testid": "modal" }, props.children);
    }),
  };
});
vi.mock("@gorhom/bottom-sheet", async () => {
  const { createElement, forwardRef, useImperativeHandle } = await import("react");
  return {
    BottomSheetScrollView: forwardRef(function ScrollStub(props: { children: ReactNode }, ref) {
      useImperativeHandle(ref, () => ({ scrollToEnd: fixture.scrollToEnd }), []);
      return createElement("div", { "data-testid": "sheet-scroll" }, props.children);
    }),
  };
});

let frames: FrameRequestCallback[] = [];

function runFrames() {
  const queued = frames;
  frames = [];
  act(() => queued.forEach((callback) => callback(0)));
}

function sheet(visible: boolean, onClose: () => void, calls: string[] = ["first call"]) {
  return (
    <OverviewToolCallGroupSheet visible={visible} summary="Ran 2 commands" onClose={onClose}>
      {calls.map((call) => (
        <span key={call}>{call}</span>
      ))}
    </OverviewToolCallGroupSheet>
  );
}

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.splice(id - 1, 1);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  fixture.modalProps = null;
});

describe("OverviewToolCallGroupSheet", () => {
  it("shows the group's summary above its calls in a two-stop sheet", () => {
    render(sheet(true, vi.fn()));

    expect(screen.getByTestId("tool-call-group-sheet-summary").textContent).toBe("Ran 2 commands");
    expect(screen.getByTestId("sheet-scroll").textContent).toBe("first call");
    expect(fixture.modalProps).toMatchObject({
      snapPoints: ["60%", "95%"],
      enablePanDownToClose: true,
    });
  });

  it("presents when it becomes visible and dismisses when it is hidden again", () => {
    const onClose = vi.fn();
    const view = render(sheet(false, onClose));
    expect(fixture.present).not.toHaveBeenCalled();

    view.rerender(sheet(true, onClose));
    expect(fixture.present).toHaveBeenCalledTimes(1);

    act(() => fixture.modalProps?.onChange(0));
    view.rerender(sheet(false, onClose));
    expect(fixture.dismiss).toHaveBeenCalledTimes(1);
  });

  it("closes from its close button", () => {
    const onClose = vi.fn();
    render(sheet(true, onClose));

    const close = screen.getByTestId("tool-call-group-sheet-close");
    expect(close.getAttribute("aria-label")).toBe("common.actions.close");
    fireEvent.click(close);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("reports a swipe-down dismissal to its owner", () => {
    const onClose = vi.fn();
    render(sheet(true, onClose));
    act(() => fixture.modalProps?.onChange(0));

    act(() => fixture.modalProps?.onDismiss());

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("scrolls to the latest call when it opens and whenever the calls change", () => {
    const onClose = vi.fn();
    const view = render(sheet(true, onClose));
    expect(fixture.scrollToEnd).not.toHaveBeenCalled();

    runFrames();
    expect(fixture.scrollToEnd).toHaveBeenCalledTimes(1);
    expect(fixture.scrollToEnd).toHaveBeenLastCalledWith({ animated: false });

    view.rerender(sheet(true, onClose, ["first call", "second call"]));
    runFrames();
    expect(fixture.scrollToEnd).toHaveBeenCalledTimes(2);
  });

  it("does not scroll while hidden, and drops a pending scroll when it hides", () => {
    const onClose = vi.fn();
    const view = render(sheet(false, onClose));
    runFrames();
    expect(fixture.scrollToEnd).not.toHaveBeenCalled();

    view.rerender(sheet(true, onClose));
    view.rerender(sheet(false, onClose));
    runFrames();

    expect(fixture.scrollToEnd).not.toHaveBeenCalled();
  });
});
