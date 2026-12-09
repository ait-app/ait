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

function Picker({ onSelect }: { onSelect: (id: string) => void }) {
  const anchorRef = useRef<View>(null);
  return (
    <>
      <View ref={anchorRef} testID="trigger" style={{ width: 240, height: 28 }} />
      <Combobox
        anchorRef={anchorRef}
        open
        desktopPlacement="top-start"
        desktopFixedHeight={400}
        options={options}
        value=""
        onSelect={onSelect}
        footer={<Text>Reasoning effort</Text>}
      />
    </>
  );
}

it("keeps an upward picker inside the window as the composer reflows", async () => {
  await i18n.changeLanguage("en");
  await page.viewport(900, 600);
  const container = document.createElement("div");
  // Simulate composer reflow when the window width changes without a height change.
  container.style.cssText = "position:fixed;top:calc(80vw - 480px);left:48px";
  document.body.append(container);
  const root = createRoot(container);
  try {
    const onSelect = vi.fn();
    flushSync(() => root.render(<Picker onSelect={onSelect} />));
    const trigger = page.getByTestId("trigger").element();
    const panel = page.getByTestId("combobox-desktop-container");
    const search = panel.getByRole("textbox");
    const footer = panel.getByText("Reasoning effort");
    const lastOption = panel.getByRole("button", { name: "Model 20" });

    const anchorGap = () =>
      trigger.getBoundingClientRect().top - panel.element().getBoundingClientRect().bottom;
    for (const width of [900, 1200, 900]) {
      await page.viewport(width, 600);
      await expect.poll(anchorGap).toBeCloseTo(5);
      const bounds = panel.element().getBoundingClientRect();
      expect(bounds.top).toBeGreaterThanOrEqual(16);
      expect(search.element().getBoundingClientRect().top).toBeGreaterThan(bounds.top);
      expect(footer.element().getBoundingClientRect().bottom).toBeLessThan(bounds.bottom);
    }
    await lastOption.click();
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("19");
  } finally {
    flushSync(() => root.unmount());
    container.remove();
  }
});
