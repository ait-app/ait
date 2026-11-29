import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ installed: [] as string[] }));

vi.mock("./crypto", () => ({ polyfillCrypto: () => h.installed.push("crypto") }));
vi.mock("./navigator", () => ({ polyfillNavigator: () => h.installed.push("navigator") }));
vi.mock("./screen-orientation", () => ({
  polyfillScreenOrientation: () => h.installed.push("screen-orientation"),
}));

it("installs every early polyfill once, as a side effect of being imported", async () => {
  expect(h.installed).toEqual([]);
  await import("./install-early");
  expect(h.installed).toEqual(["crypto", "navigator", "screen-orientation"]);

  await import("./install-early");
  expect(h.installed).toHaveLength(3);
});
