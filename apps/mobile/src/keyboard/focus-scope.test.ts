import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveKeyboardFocusScope } from "./focus-scope";

class FakeNode {
  parentElement: FakeElement | null = null;
}

class FakeElement extends FakeNode {
  tagName: string;
  isContentEditable = false;
  private selectors: Set<string>;

  constructor(input?: { tagName?: string; selectors?: string[]; isContentEditable?: boolean }) {
    super();
    this.tagName = (input?.tagName ?? "div").toUpperCase();
    this.selectors = new Set(input?.selectors ?? []);
    if (input?.isContentEditable) {
      this.isContentEditable = true;
    }
  }

  closest(selector: string): FakeElement | null {
    if (this.selectors.has(selector)) {
      return this;
    }
    return this.parentElement?.closest(selector) ?? null;
  }
}

describe("resolveKeyboardFocusScope", () => {
  const globalRef = globalThis as {
    Element?: unknown;
    Node?: unknown;
    document?: { activeElement?: unknown };
  };
  const originalElement = globalRef.Element;
  const originalNode = globalRef.Node;
  const originalDocument = globalRef.document;

  beforeEach(() => {
    globalRef.Element = FakeElement;
    globalRef.Node = FakeNode;
    globalRef.document = { activeElement: null };
  });

  afterEach(() => {
    globalRef.Element = originalElement;
    globalRef.Node = originalNode;
    globalRef.document = originalDocument;
  });

  it("resolves terminal scope from the direct keyboard event target", () => {
    const target = new FakeElement({ selectors: [".xterm"] });
    const scope = resolveKeyboardFocusScope({
      target: target as unknown as EventTarget,
      commandCenterOpen: false,
    });
    expect(scope).toBe("terminal");
  });

  it("falls back to activeElement when target is not an Element", () => {
    const activeElement = new FakeElement({ selectors: [".xterm"] });
    globalRef.document = { activeElement };
    const scope = resolveKeyboardFocusScope({
      target: null,
      commandCenterOpen: false,
    });
    expect(scope).toBe("terminal");
  });

  it("detects editable scope from activeElement fallback", () => {
    const activeElement = new FakeElement({ tagName: "input" });
    globalRef.document = { activeElement };
    const scope = resolveKeyboardFocusScope({
      target: null,
      commandCenterOpen: false,
    });
    expect(scope).toBe("editable");
  });
  it("reports the command center when nothing is focused and it is open", () => {
    expect(resolveKeyboardFocusScope({ target: null, commandCenterOpen: false })).toBe("other");
    expect(resolveKeyboardFocusScope({ target: null, commandCenterOpen: true })).toBe(
      "command-center",
    );
  });

  it("resolves the command center from its panel only while it is open", () => {
    const panel = new FakeElement({ selectors: ["[data-testid='command-center-panel']"] });
    const input = new FakeElement({ tagName: "input" });
    input.parentElement = panel;
    const target = input as unknown as EventTarget;
    expect(resolveKeyboardFocusScope({ target, commandCenterOpen: true })).toBe("command-center");
    expect(resolveKeyboardFocusScope({ target, commandCenterOpen: false })).toBe("editable");
  });

  it("resolves the message input from an ancestor of the target", () => {
    const root = new FakeElement({ selectors: ["[data-testid='message-input-root']"] });
    const textarea = new FakeElement({ tagName: "textarea" });
    textarea.parentElement = root;
    expect(
      resolveKeyboardFocusScope({
        target: textarea as unknown as EventTarget,
        commandCenterOpen: false,
      }),
    ).toBe("message-input");
  });

  it("treats content-editable elements as editable", () => {
    const target = new FakeElement({ isContentEditable: true }) as unknown as EventTarget;
    expect(resolveKeyboardFocusScope({ target, commandCenterOpen: false })).toBe("editable");
  });

  it("routes editable and plain focus to the open command center", () => {
    const select = new FakeElement({ tagName: "select" }) as unknown as EventTarget;
    const plain = new FakeElement({ tagName: "div" }) as unknown as EventTarget;
    expect(resolveKeyboardFocusScope({ target: select, commandCenterOpen: true })).toBe(
      "command-center",
    );
    expect(resolveKeyboardFocusScope({ target: plain, commandCenterOpen: true })).toBe(
      "command-center",
    );
    expect(resolveKeyboardFocusScope({ target: plain, commandCenterOpen: false })).toBe("other");
  });
});
