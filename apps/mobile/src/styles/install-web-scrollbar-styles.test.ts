// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { WEB_SCROLLBAR_SIZE_PX, WEB_SCROLLBAR_WIDTH } from "./web-scrollbar";
import { installWebScrollbarStyles } from "./install-web-scrollbar-styles.web";

const installed = () => document.querySelectorAll("#paseo-web-scrollbar-styles");

afterEach(() => {
  installed().forEach((style) => style.remove());
});

describe("installWebScrollbarStyles (web)", () => {
  it("adds one stylesheet that sizes and tints scrollbars from the theme variables", () => {
    const remove = installWebScrollbarStyles();

    expect(installed()).toHaveLength(1);
    const css = installed()[0]!.textContent!;
    expect(installed()[0]!.parentElement === document.head).toBe(true);
    expect(css).toContain(`scrollbar-width: ${WEB_SCROLLBAR_WIDTH};`);
    expect(css).toContain(`width: ${WEB_SCROLLBAR_SIZE_PX}px;`);
    expect(css).toContain("var(--colors-foreground-extra-muted)");
    expect(css).toContain('[data-overlay-scrollbar="true"]::-webkit-scrollbar');

    remove();
    expect(installed()).toHaveLength(0);
  });

  it("does not install twice, and a redundant install cannot remove the first", () => {
    const remove = installWebScrollbarStyles();
    const redundant = installWebScrollbarStyles();
    expect(installed()).toHaveLength(1);

    redundant();
    expect(installed()).toHaveLength(1);

    remove();
    expect(installed()).toHaveLength(0);
  });
});

describe("installWebScrollbarStyles (native fallback)", () => {
  it("installs nothing and returns a no-op cleanup", async () => {
    const path = "./install-web-scrollbar-styles.ts";
    const fallback = (await import(
      /* @vite-ignore */ path
    )) as typeof import("./install-web-scrollbar-styles");

    const remove = fallback.installWebScrollbarStyles();
    expect(installed()).toHaveLength(0);
    expect(remove()).toBeUndefined();
  });
});
