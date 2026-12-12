import { expect, it } from "vitest";
import { availableName, catalog, categories, pluginConfig } from "./catalog";
import { isValidMcpName, parseMcpPaste } from "./config";

it("ships unique, installable plugins with documentation and no bundled credentials", () => {
  expect(new Set(catalog.map((entry) => entry.id)).size).toBe(catalog.length);
  expect(new Set(catalog.map((entry) => entry.name)).size).toBe(catalog.length);
  expect(new Set(catalog.map((entry) => entry.category))).toEqual(new Set(categories.slice(1)));
  for (const item of catalog) {
    expect(item.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(isValidMcpName(item.name)).toBe(true);
    expect(new URL(item.docs).protocol).toBe("https:");
    expect(parseMcpPaste(JSON.stringify(item.config))?.config).toEqual(item.config);
    if (item.config.type === "http") {
      expect(item.config.headers).toBeUndefined();
      expect(new URL(item.config.url).protocol).toBe(item.id === "figma" ? "http:" : "https:");
    } else {
      expect(item.config.env).toBeUndefined();
      expect(["npx", "uvx"]).toContain(item.config.command);
    }
  }
});

it("does not mutate the catalog, reuse secrets or duplicate bearer prefixes", () => {
  for (const plugin of catalog) {
    const config = pluginConfig(plugin, "fixture");
    if (!plugin.credential) expect(config).toEqual(plugin.config);
    else if (config.type === "http") {
      expect(config.headers).toEqual({ Authorization: "Bearer fixture" });
      expect(pluginConfig(plugin, " Bearer fixture ")).toEqual(config);
    } else {
      expect(config.env).toEqual({ [plugin.credential.key]: "fixture" });
    }
    expect(JSON.stringify(pluginConfig(plugin, ""))).not.toContain("fixture");
  }
});

it("keeps imported names intact, including previous aliases", () => {
  expect(availableName("github", ["other"])).toBe("github");
  expect(availableName("github", ["GitHub", "github-2", "github-4"])).toBe("github-3");
});
