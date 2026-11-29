/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { applyRootUiFont } from "./apply-root-font.web";

function uiFontVariable(): string {
  return document.documentElement.style.getPropertyValue("--paseo-ui-font");
}

function injectedRules(): HTMLElement[] {
  return Array.from(document.head.querySelectorAll<HTMLElement>("#paseo-ui-font"));
}

afterEach(() => {
  document.documentElement.style.removeProperty("--paseo-ui-font");
  document.head.replaceChildren();
});

describe("applyRootUiFont", () => {
  it("points all interface text at the font stack, leaving monospace surfaces alone", () => {
    applyRootUiFont('"Inter", system-ui, sans-serif');

    expect(uiFontVariable()).toBe('"Inter", system-ui, sans-serif');
    const rules = injectedRules();
    expect(rules).toHaveLength(1);
    expect(rules[0]?.tagName).toBe("STYLE");
    expect(rules[0]?.textContent).toContain("font-family:var(--paseo-ui-font)");
    expect(rules[0]?.textContent).toContain(":not([data-pmono])");
    expect(rules[0]?.textContent).toContain(":not([data-pmono] *)");
  });

  it("switches fonts by updating the variable, without injecting a second rule", () => {
    applyRootUiFont("Inter");
    const [rule] = injectedRules();

    applyRootUiFont("Georgia, serif");

    expect(uiFontVariable()).toBe("Georgia, serif");
    expect(injectedRules()).toEqual([rule]);
  });

  it("strips characters that could break out of the CSS value", () => {
    applyRootUiFont("Inter;}\n</style><script>alert(1)</script>{color:red}");

    expect(uiFontVariable()).toBe("Inter /stylescriptalert1/scriptcolor:red");
  });

  it("keeps the current font when given nothing usable", () => {
    applyRootUiFont("Inter");

    applyRootUiFont("   ");
    applyRootUiFont("{};()<>");

    expect(uiFontVariable()).toBe("Inter");
  });

  it("injects nothing when the first font it is given is empty", () => {
    applyRootUiFont("");

    expect(uiFontVariable()).toBe("");
    expect(injectedRules()).toEqual([]);
  });
});
