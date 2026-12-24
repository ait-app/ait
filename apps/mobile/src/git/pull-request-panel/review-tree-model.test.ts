import { it, expect } from "vitest";
import { compactFolder, fileTree, middlePath } from "./review-tree-model";

it("retains full paths for repeated names and file-to-directory changes", () => {
  const files = ["foo", "foo/bar.ts", "app/src/bar.ts", "app/src/test.ts"].map((path) => ({
    path,
  }));
  const tree = fileTree(files, "");
  expect(tree.get("foo")?.file).toBe(files[0]);
  expect(tree.get("foo/")?.children.get("bar.ts")?.file).toBe(files[1]);
  expect(tree.get("app/")?.children.get("src/")?.children.size).toBe(2);
  const filtered = fileTree(files, " SRC/bar ");
  expect(filtered.size).toBe(1);
  expect(filtered.get("app/")?.children.get("src/")?.children.get("bar.ts")?.file).toBe(files[2]);
});
it("keeps the filename and both ends of long paths visible", () => {
  expect(middlePath("config.rs", 12)).toBe("config.rs");
  expect(middlePath("crates/provider/opencode/src/config.rs", 16)).toBe("crate…/config.rs");
});

it("keeps the diff order and condenses single-child directories", () => {
  const root = compactFolder(
    fileTree(
      ["a/b/config.rs", "a/b/config/tests.rs"].map((path) => ({ path })),
      "",
    ).get("a/")!,
  );
  expect(root.name).toBe("a/b");
  expect([...root.children.keys()]).toEqual(["config.rs", "config/"]);
});
