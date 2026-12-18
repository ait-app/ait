import { describe, expect, it } from "vitest";
import type { ListProviderFeaturesResponseMessage } from "@ait/protocol/messages";
import { normalizeListProviderFeaturesPayload } from "./normalize-provider-features.js";

type Payload = ListProviderFeaturesResponseMessage["payload"];

function payload(features: Payload["features"]): Payload {
  return {
    provider: "omp",
    features,
    error: null,
    fetchedAt: "2026-12-18T00:00:00Z",
    requestId: "request",
  };
}

describe("provider feature option expansion", () => {
  it("materializes effort choices from base model metadata", () => {
    const input = payload([
      {
        type: "select",
        id: "modelRole.task",
        label: "Worker model (task)",
        value: "native",
        options: [
          { id: "native", label: "Use OMP setting", isDefault: true },
          { id: "unset", label: "Unassigned" },
          {
            id: "test/model",
            label: "Test · test/model",
            metadata: { efforts: ["auto", "off", "high"] },
          },
          { id: "test/plain", label: "Plain · test/plain" },
        ],
      },
    ]);

    const output = normalizeListProviderFeaturesPayload(input);
    const feature = output.features?.[0];
    expect(feature?.type).toBe("select");
    if (feature?.type !== "select") {
      throw new Error("expected select feature");
    }
    expect(feature.options).toEqual([
      { id: "native", label: "Use OMP setting", isDefault: true },
      { id: "unset", label: "Unassigned" },
      {
        id: "test/model",
        label: "Test · test/model",
        metadata: { efforts: ["auto", "off", "high"] },
      },
      { id: "test/model:auto", label: "Test · test/model (auto)" },
      { id: "test/model:off", label: "Test · test/model (off)" },
      { id: "test/model:high", label: "Test · test/model (high)" },
      { id: "test/plain", label: "Plain · test/plain" },
    ]);
  });

  it("keeps explicit effort options from older daemons without duplicates", () => {
    const input = payload([
      {
        type: "select",
        id: "modelRole.task",
        label: "Worker model (task)",
        value: "native",
        options: [
          {
            id: "test/model",
            label: "Test · test/model",
            metadata: { efforts: ["high", "low"] },
          },
          { id: "test/model:high", label: "Test · test/model (high)" },
        ],
      },
    ]);

    const output = normalizeListProviderFeaturesPayload(input);
    const feature = output.features?.[0];
    if (feature?.type !== "select") {
      throw new Error("expected select feature");
    }
    const ids = feature.options.map((option) => option.id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids)).toEqual(new Set(["test/model", "test/model:high", "test/model:low"]));
    expect(feature.options.find((option) => option.id === "test/model:high")?.label).toBe(
      "Test · test/model (high)",
    );
  });

  it("leaves payloads without expandable options untouched", () => {
    const input = payload([
      { type: "toggle", id: "advisorEnabled", label: "Advisor", value: true },
    ]);
    expect(normalizeListProviderFeaturesPayload(input)).toBe(input);
    const empty = payload(undefined);
    expect(normalizeListProviderFeaturesPayload(empty)).toBe(empty);
  });
});
