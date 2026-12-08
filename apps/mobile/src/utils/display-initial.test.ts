import { describe, expect, it } from "vitest";
import { displayInitial, projectMonogram } from "./display-initial";

describe("displayInitial", () => {
  it("keeps an astral first character whole", () => {
    expect(displayInitial("\u{1F600}App")).toBe("\u{1F600}");
  });

  it("uppercases a letter", () => {
    expect(displayInitial("paseo")).toBe("P");
  });

  it("returns an empty string for an empty value", () => {
    expect(displayInitial("")).toBe("");
  });
});

describe("projectMonogram", () => {
  it("takes the first two letters of a single word", () => {
    expect(projectMonogram("storefront")).toBe("ST");
  });

  it("takes the first letter of each of the first two words", () => {
    expect(projectMonogram("billing-api")).toBe("BA");
    expect(projectMonogram("docs_site v2")).toBe("DS");
  });

  it("shows one character for a name starting with CJK", () => {
    expect(projectMonogram("项目管理")).toBe("项");
    expect(projectMonogram("プロジェクト")).toBe("プ");
  });

  it("keeps a leading emoji whole", () => {
    expect(projectMonogram("\u{1F600}App")).toBe("\u{1F600}");
  });

  it("handles short and empty names", () => {
    expect(projectMonogram("a")).toBe("A");
    expect(projectMonogram("  ")).toBe("");
  });
});
