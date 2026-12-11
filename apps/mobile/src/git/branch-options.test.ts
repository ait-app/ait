import { describe, expect, it } from "vitest";
import { filterAndRankComboboxOptions } from "@/components/ui/combobox-options";
import { branchOption } from "./branch-options";

describe("branchOption", () => {
  const options = ["main", "release/1.2", "feature/login"].map(branchOption);

  function found(search: string): string[] {
    return filterAndRankComboboxOptions(options, search).map((option) => option.id);
  }

  it("shows the short branch name", () => {
    expect(branchOption("release/1.2")).toMatchObject({ id: "release/1.2", label: "release/1.2" });
  });

  it.each(["release", "origin/release", "refs/heads/release", "refs/remotes/origin/release"])(
    "keeps a branch the host matched for %s when the picker filters again",
    (search) => {
      expect(found(search)).toEqual(["release/1.2"]);
    },
  );

  it("still drops a branch the filter does not name", () => {
    expect(found("origin/nothing")).toEqual([]);
  });
});
