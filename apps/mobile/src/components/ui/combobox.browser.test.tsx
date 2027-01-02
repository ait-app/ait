import { useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Text, View } from "react-native";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { Combobox } from "./combobox";

vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => false,
}));

const options = Array.from({ length: 20 }, (_, index) => ({
  id: String(index),
  label: `Model ${index + 1}`,
}));

function Picker({
  onSelect,
  fixedHeight,
  placement = "top-start",
}: {
  onSelect: (id: string) => void;
  fixedHeight?: number;
  placement?: "top-start" | "auto";
}) {
  const anchorRef = useRef<View>(null);
  return (
    <>
      <View ref={anchorRef} testID="trigger" style={{ width: 240, height: 28 }} />
      <Combobox
        anchorRef={anchorRef}
        open
        desktopPlacement={placement}
        desktopFixedHeight={fixedHeight}
        options={options}
        value=""
        onSelect={onSelect}
        footer={<Text>Reasoning effort</Text>}
      />
    </>
  );
}

it("uses the roomier side only when the full picker cannot fit above the composer", async () => {
  await i18n.changeLanguage("en");
  await page.viewport(900, 600);
  const container = document.createElement("div");
  // Simulate composer reflow when the window width changes without a height change.
  container.style.cssText = "position:fixed;top:calc(80vw - 480px);left:48px";
  document.body.append(container);
  const root = createRoot(container);
  try {
    const onSelect = vi.fn();
    const render = (fixedHeight: number) =>
      flushSync(() => root.render(<Picker onSelect={onSelect} fixedHeight={fixedHeight} />));
    render(170);
    const trigger = page.getByTestId("trigger").element();
    const panel = page.getByTestId("combobox-desktop-container");
    const search = panel.getByRole("textbox");
    const footer = panel.getByText("Reasoning effort");
    const lastOption = panel.getByRole("button", { name: "Model 20" });

    async function expectPlacement(side: "above" | "below") {
      await expect
        .poll(() => {
          const anchor = trigger.getBoundingClientRect();
          const bounds = panel.element().getBoundingClientRect();
          return side === "above" ? anchor.top - bounds.bottom : bounds.top - anchor.bottom;
        })
        .toBeCloseTo(5);
      const bounds = panel.element().getBoundingClientRect();
      expect(bounds.top).toBeGreaterThanOrEqual(16);
      expect(bounds.bottom).toBeLessThanOrEqual(584);
      expect(search.element().getBoundingClientRect().top).toBeGreaterThan(bounds.top);
      expect(footer.element().getBoundingClientRect().bottom).toBeLessThan(bounds.bottom);
      return bounds;
    }

    // A short menu fits above even though there is more room below.
    await expectPlacement("above");
    // The body alone fits above, but its footer must be counted too.
    render(215);
    await expectPlacement("below");

    render(400);
    expect((await expectPlacement("below")).bottom).toBe(584);
    await page.viewport(1200, 600);
    expect((await expectPlacement("above")).height).toBe(400);
    await page.viewport(1000, 600);
    expect((await expectPlacement("above")).top).toBe(16);
    await page.viewport(900, 600);
    await expectPlacement("below");
    await lastOption.click();
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("19");
  } finally {
    flushSync(() => root.unmount());
    container.remove();
  }
});

it("keeps an auto-sized picker's options reachable at either edge of the viewport", async () => {
  await i18n.changeLanguage("en");
  await page.viewport(900, 600);
  for (const top of [30, 530]) {
    const container = document.createElement("div");
    container.style.cssText = `position:fixed;top:${top}px;left:48px`;
    document.body.append(container);
    const root = createRoot(container);
    try {
      const onSelect = vi.fn();
      flushSync(() => root.render(<Picker onSelect={onSelect} placement="auto" />));
      const panel = page.getByTestId("combobox-desktop-container");
      const first = panel.getByRole("button", { name: "Model 1", exact: true });
      await expect.element(first).toBeVisible();
      await first.click({ timeout: 3000 });
      expect(onSelect).toHaveBeenCalledExactlyOnceWith("0");
      const anchor = page.getByTestId("trigger").element().getBoundingClientRect();
      const frame = panel.element().getBoundingClientRect();
      expect(top === 30 ? frame.top - anchor.bottom : anchor.top - frame.bottom).toBeCloseTo(5);
    } finally {
      flushSync(() => root.unmount());
      container.remove();
    }
  }
});
