import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { categories } from "./catalog";
import { defaultFilter, MarketHeader, Marketplace } from "./marketplace";

it("wraps Chinese marketplace controls and switches from three columns to one on a phone", async () => {
  await i18n.changeLanguage("zh-CN");
  const container = document.createElement("div");
  container.style.width = "1008px";
  document.body.append(container);
  const root = createRoot(container);
  const select = vi.fn();
  const firstRow = () => {
    const cards = Array.from(container.querySelectorAll('[data-testid^="mcp-plugin-"]'));
    const tops = cards.map((card) => card.getBoundingClientRect().top);
    return tops.filter((top) => top === tops[0]).length;
  };
  try {
    flushSync(() =>
      root.render(
        <>
          <MarketHeader
            tab="discover"
            count={0}
            busy={false}
            scanning={false}
            onTab={vi.fn()}
            onScan={vi.fn()}
            onAdd={vi.fn()}
          />
          <Marketplace
            servers={[]}
            filter={defaultFilter}
            onFilter={vi.fn()}
            onSelect={select}
            busy={false}
          />
        </>,
      ),
    );
    await expect.poll(firstRow).toBe(3);
    // Usable space after the 390px phone layout reserves its gutters.
    container.style.width = "348px";
    const github = page.getByTestId("mcp-plugin-github");
    await expect.poll(() => github.element().getBoundingClientRect().width).toBe(348);
    await expect.poll(firstRow).toBe(1);
    await expect.element(page.getByTestId("mcp-discover")).toHaveTextContent("插件市场");
    const bounds = container.getBoundingClientRect();
    const controls = [
      "discover",
      "installed",
      "scan",
      "add",
      "market-search",
      ...categories.map((category) => `category-${category}`),
    ];
    for (const id of controls) {
      const rect = page.getByTestId(`mcp-${id}`).element().getBoundingClientRect();
      expect(rect.width, id).toBeGreaterThan(0);
      expect(rect.left, id).toBeGreaterThanOrEqual(bounds.left);
      expect(rect.right, id).toBeLessThanOrEqual(bounds.right);
    }
    await github.click();
    expect(select).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: "github" }),
      undefined,
    );
  } finally {
    flushSync(() => root.unmount());
    container.remove();
  }
});
