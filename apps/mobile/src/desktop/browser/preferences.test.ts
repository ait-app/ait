import { describe, expect, it } from "vitest";
import { searchTemplateFor } from "./preferences";

describe("searchTemplateFor", () => {
  it("returns each built-in engine's template and ignores the custom URL", () => {
    const customSearchUrl = "https://duckduckgo.com/?q=%s";
    expect(searchTemplateFor({ engine: "Bing", customSearchUrl })).toBe(
      "https://www.bing.com/search?q=%s",
    );
    expect(searchTemplateFor({ engine: "Google", customSearchUrl })).toBe(
      "https://www.google.com/search?q=%s",
    );
    expect(searchTemplateFor({ engine: "Baidu", customSearchUrl })).toBe(
      "https://www.baidu.com/s?wd=%s",
    );
  });

  it("uses a valid custom template, trimmed", () => {
    expect(
      searchTemplateFor({ engine: "Custom", customSearchUrl: " https://duckduckgo.com/?q=%s " }),
    ).toBe("https://duckduckgo.com/?q=%s");
  });

  it.each(["", "https://duckduckgo.com/", "javascript:%s"])(
    "falls back to Bing for the custom value %j",
    (customSearchUrl) => {
      expect(searchTemplateFor({ engine: "Custom", customSearchUrl })).toBe(
        "https://www.bing.com/search?q=%s",
      );
    },
  );
});
