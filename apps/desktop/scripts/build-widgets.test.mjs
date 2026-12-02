import assert from "node:assert/strict";
import { test } from "vitest";
import { widgetConfiguration } from "./build-widgets.cjs";

test("team-scoped App Group matches the extension's containing app", () => {
  assert.deepEqual(widgetConfiguration({ teamId: "ABCDEFGHIJ" }), {
    appGroup: "ABCDEFGHIJ.dev.ait.desktop.quota",
    bundleId: "dev.ait.desktop.quota-widget",
    signed: true,
  });
  assert.equal(widgetConfiguration({}).signed, false);
});
test("rejects identifiers that could corrupt generated code or entitlements", () => {
  assert.throws(() => widgetConfiguration({ teamId: 'bad"' }));
  assert.throws(() => widgetConfiguration({ bundleId: "../../other" }));
});
