import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LinkedText } from "./linked-text";

const { openExternalUrl } = vi.hoisted(() => ({ openExternalUrl: vi.fn(async () => {}) }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl }));

const HEAD = "https://example.com/reports/2026";
const MIDDLE = "/quarter-4/regional/sales-by-team";
const TAIL = "/summary.html#q4";
const URL = `${HEAD}${MIDDLE}${TAIL}`;

const mounted: { root: Root; container: HTMLDivElement }[] = [];

function mount(text: string): HTMLDivElement {
  const container = document.createElement("div");
  container.style.width = "800px";
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(<LinkedText text={text} style={{ fontSize: 15 }} />));
  mounted.push({ root, container });
  return container;
}

function chipsIn(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>("[data-link-chip]")];
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
  window.getSelection()?.removeAllRanges();
  openExternalUrl.mockClear();
});

describe("LinkedText", () => {
  it("shows each URL as a link chip and leaves the rest as text", () => {
    const container = mount(`read ${URL}, then https://a.io/b.`);
    const [long, short] = chipsIn(container);
    expect(container.textContent).toBe(`read ${HEAD}${MIDDLE}…${TAIL}, then https://a.io/b.`);
    expect(short.textContent).toBe("https://a.io/b");
    expect(long.getAttribute("role")).toBe("link");
    expect(long.getAttribute("aria-label")).toBe(URL);
    expect(getComputedStyle(long).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  });

  it("shows a long URL by its two ends", () => {
    const [chip] = chipsIn(mount(URL));
    const parts = [...chip.querySelectorAll("span")];
    const middle = parts.find((part) => part.textContent === MIDDLE);
    // The hidden middle is in the page, so a selection copies it, but takes no room.
    expect(middle?.getBoundingClientRect().width).toBe(0);
    const ellipsis = parts.find((part) => part.textContent === "…");
    expect(ellipsis?.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(chip.textContent?.endsWith(TAIL)).toBe(true);
  });

  it("copies a selected long URL whole", () => {
    const container = mount(`read ${URL} now`);
    const range = document.createRange();
    range.selectNodeContents(container);
    window.getSelection()?.addRange(range);
    expect(window.getSelection()?.toString()).toBe(`read ${URL} now`);
  });

  it("opens the URL on a click, but not at the end of a selection", () => {
    const [chip] = chipsIn(mount(`go ${URL}`));
    act(() => chip.click());
    expect(openExternalUrl).toHaveBeenCalledWith(URL);

    openExternalUrl.mockClear();
    const range = document.createRange();
    range.selectNodeContents(chip);
    window.getSelection()?.addRange(range);
    act(() => chip.click());
    expect(openExternalUrl).not.toHaveBeenCalled();
  });

  it("renders text without a URL as plain text", () => {
    const container = mount("nothing to link");
    expect(chipsIn(container)).toEqual([]);
    expect(container.textContent).toBe("nothing to link");
  });
});
