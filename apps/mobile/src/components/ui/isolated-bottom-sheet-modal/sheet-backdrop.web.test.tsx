/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { SheetBackdrop } from "./sheet-backdrop.web";

const sheet = vi.hoisted(() => ({
  dismiss: vi.fn(),
  close: vi.fn(),
  backdropProps: null as Record<string, unknown> | null,
}));

vi.mock("@gorhom/bottom-sheet", () => ({
  BottomSheetBackdrop: (props: Record<string, unknown>) => {
    sheet.backdropProps = props;
    return <div data-testid="scrim" />;
  },
  useBottomSheetModal: () => ({ dismiss: sheet.dismiss }),
  useBottomSheet: () => ({ close: sheet.close }),
}));

const animated = { animatedIndex: { value: 0 }, animatedPosition: { value: 0 }, style: null };
type BackdropProps = React.ComponentProps<typeof SheetBackdrop>;

function renderBackdrop(pressBehavior: BackdropProps["pressBehavior"], opacity?: number) {
  return render(
    <SheetBackdrop
      {...(animated as unknown as BackdropProps)}
      pressBehavior={pressBehavior}
      opacity={opacity}
    />,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  sheet.backdropProps = null;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("SheetBackdrop on web", () => {
  it("dismisses the top sheet when the backdrop is pressed", () => {
    renderBackdrop("dismiss");

    fireEvent.click(screen.getByRole("button", { name: i18n.t("common.bottomSheetBackdrop") }));

    expect(sheet.dismiss).toHaveBeenCalledOnce();
    expect(sheet.close).not.toHaveBeenCalled();
  });

  it("only slides its own sheet down when that sheet may veto the close", () => {
    renderBackdrop("close");

    fireEvent.click(screen.getByRole("button", { name: i18n.t("common.bottomSheetBackdrop") }));

    expect(sheet.close).toHaveBeenCalledOnce();
    expect(sheet.dismiss).not.toHaveBeenCalled();
  });

  it("draws the scrim from the first snap point, and keeps the scrim itself from handling presses", () => {
    renderBackdrop("dismiss", 0.45);

    expect(screen.getByTestId("scrim")).toBeTruthy();
    expect(sheet.backdropProps).toMatchObject({
      appearsOnIndex: 0,
      disappearsOnIndex: -1,
      pressBehavior: "none",
      accessible: false,
      opacity: 0.45,
      animatedIndex: animated.animatedIndex,
    });
  });
});

describe("SheetBackdrop on native", () => {
  it("leaves the press to the native scrim, which closes its own sheet", async () => {
    const native = await vi.importActual<typeof import("./sheet-backdrop")>("./sheet-backdrop.tsx");
    render(
      <native.SheetBackdrop
        {...(animated as unknown as BackdropProps)}
        pressBehavior="dismiss"
        opacity={0.3}
      />,
    );

    expect(screen.queryByRole("button")).toBeNull();
    expect(sheet.backdropProps).toMatchObject({
      appearsOnIndex: 0,
      disappearsOnIndex: -1,
      opacity: 0.3,
    });
    expect(sheet.backdropProps).not.toHaveProperty("pressBehavior");
  });
});
