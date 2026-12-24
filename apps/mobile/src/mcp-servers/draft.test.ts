import { expect, it } from "vitest";
import { draftFromConfig, draftToConfig } from "./draft";

it("sends unedited arguments back as they were", () => {
  const args = ["--prefix", "", "first\nsecond"];
  const draft = draftFromConfig({ type: "stdio", command: "npx", args });

  expect(draftToConfig(draft)).toEqual({ type: "stdio", command: "npx", args });
  expect(draftToConfig({ ...draft, args: "--only\n" })).toEqual({
    type: "stdio",
    command: "npx",
    args: ["--only"],
  });
});
