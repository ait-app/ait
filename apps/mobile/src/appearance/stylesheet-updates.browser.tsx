import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import "react-native-unistyles";

/** The parts of the patched Unistyles stylesheet these tests drive; the package does not export it. */
interface CSSState {
  set(rule: {
    className: string;
    propertyKey: string;
    value: string;
    mediaQuery?: string;
    isMq?: boolean;
  }): void;
  add(className: string, style: object): void;
  remove(className: string): void;
  addTheme(name: string, theme: object): void;
  recreate(): void;
  reset(): void;
  getStyles(): string;
}

const WIDE = "@media (min-width: 1px)";
const NARROW = "@media (max-width: 1px)";
let State: new (services: { runtime: object }) => CSSState;
let css: CSSState;

beforeAll(async () => {
  // A path held in a variable keeps the library's own sources out of this app's type check.
  const statePath: string = "../../../../node_modules/react-native-unistyles/src/web/css/state.ts";
  State = (await import(/* @vite-ignore */ statePath)).CSSState;
  // The library's own instance adopted this tag; each test starts from an empty one.
  document.querySelector("#unistyles-web")?.remove();
});

beforeEach(() => {
  css = new State({ runtime: {} });
});

afterEach(() => tag().remove());

function tag(): HTMLStyleElement {
  return document.querySelector<HTMLStyleElement>("#unistyles-web")!;
}

function write(
  className: string,
  style: Record<string, string>,
  mediaQuery?: string,
  isMq = false,
) {
  for (const [propertyKey, value] of Object.entries(style)) {
    css.set({ className, propertyKey, value, mediaQuery, isMq });
  }
  css.add(className, {});
}

/** Every style rule in cascade order, whichever way the browser received it. */
function rules(sheet: CSSStyleSheet): string[] {
  const flatten = (list: CSSRuleList, media: string): string[] =>
    Array.from(list).flatMap((rule) => {
      if (rule instanceof CSSMediaRule) {
        return flatten(rule.cssRules, rule.conditionText === "all" ? "" : rule.conditionText);
      }
      return rule.cssText.startsWith(":not(*)") ? [] : [`${media} ${rule.cssText}`];
    });
  return flatten(sheet.cssRules, "");
}

function expectSheetToMatchText() {
  const parsed = new CSSStyleSheet();
  parsed.replaceSync(css.getStyles());
  expect(rules(tag().sheet!)).toEqual(rules(parsed));
}

it("keeps the parsed rules when a style is added, changed or removed", () => {
  css.addTheme("light", { colors: { text: "black" } });
  write("first", { color: "red" });
  const sheet = tag().sheet!;
  const group = Array.from(sheet.cssRules).at(-1) as CSSMediaRule;
  const first = group.cssRules[0];

  write("second", { color: "green" });
  write("second", { color: "blue" });
  css.remove("second");

  expect(tag().sheet).toBe(sheet);
  expect(group.cssRules[0]).toBe(first);
  expectSheetToMatchText();
});

it("orders rules like the full stylesheet text through any sequence of updates", () => {
  css.addTheme("light", { colors: { text: "black" } });
  css.addTheme("dark", { colors: { text: "white" } });
  const steps: (() => void)[] = [
    () => write("a", { color: "red" }),
    () => write("a", { color: "red" }, NARROW, true),
    // A main group that appears after a media-query group still comes before it.
    () => write("b", { color: "green", paddingTop: "1px" }, WIDE),
    () => write("b", { color: "blue" }),
    // The browser does not know this selector and drops the rule from parsed text.
    () => write("a::-moz-unknown", { color: "red" }),
    () => write("c:hover", { color: "red" }),
    // An existing rule changes in place; a removed one returns at the end.
    () => write("a", { color: "black", marginTop: "2px" }),
    () => css.remove("a"),
    () => write("a", { color: "yellow" }),
    () => css.remove("missing"),
  ];
  for (const step of steps) {
    step();
    expectSheetToMatchText();
  }
  expect(rules(tag().sheet!).length).toBeGreaterThan(6);
});

it("rebuilds the stylesheet for a changed theme and after a reset", () => {
  css.addTheme("light", { colors: { text: "black" } });
  write("a", { color: "var(--colors-text)" });
  css.addTheme("light", { colors: { text: "purple" } });
  css.recreate();
  expect(rules(tag().sheet!).join()).toContain("purple");
  expectSheetToMatchText();

  css.addTheme("extra", { colors: { text: "orange" } });
  write("b", { color: "red" });
  expect(rules(tag().sheet!).join()).toContain("orange");
  expectSheetToMatchText();

  css.reset();
  write("c", { color: "red" });
  expect(rules(tag().sheet!).join()).not.toContain(".a");
  expectSheetToMatchText();
});
