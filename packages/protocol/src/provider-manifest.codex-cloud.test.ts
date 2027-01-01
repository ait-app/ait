import { expect, it } from "vitest";
import { BUILTIN_PROVIDER_ICON_NAMES } from "./provider-icon-names.js";
import {
  BUILTIN_PROVIDER_IDS,
  getAgentProviderDefinition,
  getUnattendedModeId,
} from "./provider-manifest.js";

it("registers CodexCloud independently of the local Codex sandbox modes", () => {
  expect(BUILTIN_PROVIDER_IDS).toContain("codex-cloud");
  expect(BUILTIN_PROVIDER_ICON_NAMES).toContain("codex-cloud");
  expect(getAgentProviderDefinition("codex-cloud")).toMatchObject({
    label: "CodexCloud",
    defaultModeId: null,
    modes: [],
  });
  expect(getUnattendedModeId("codex-cloud")).toBeUndefined();
});
