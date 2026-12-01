import type { AgentModelDefinition } from "@ait/protocol/agent-types";
import { describe, expect, it } from "vitest";
import {
  findModelByReference,
  isModelReference,
  modelRouteId,
  storedModelRoute,
} from "./model-catalog";

describe("findModelByReference", () => {
  it("prefers an exact model id over another model's alias", () => {
    const models: AgentModelDefinition[] = [
      {
        provider: "claude",
        id: "canonical-model",
        label: "Canonical model",
        aliases: ["gateway-model"],
      },
      {
        provider: "claude",
        id: "gateway-model",
        label: "Exact gateway model",
      },
    ];

    expect(findModelByReference(models, "gateway-model")?.label).toBe("Exact gateway model");
  });

  it("finds the model a stored JSON route names by its provider/model id", () => {
    const models: AgentModelDefinition[] = [
      { provider: "omp", id: "openrouter/anthropic/claude", label: "Claude" },
      { provider: "omp", id: "mafia/MiniMax-M78", label: "MiniMax" },
    ];

    expect(findModelByReference(models, '["mafia","MiniMax-M78"]')?.label).toBe("MiniMax");
    expect(findModelByReference(models, '["openrouter","anthropic/claude"]')?.label).toBe("Claude");
    expect(findModelByReference(models, '["mafia","retired"]')).toBeNull();
  });
});

describe("isModelReference", () => {
  it("matches a model id by itself and by its stored JSON route only", () => {
    expect(isModelReference("mafia/MiniMax-M78", "mafia/MiniMax-M78")).toBe(true);
    expect(isModelReference("mafia/MiniMax-M78", '["mafia","MiniMax-M78"]')).toBe(true);
    expect(isModelReference("mafia/MiniMax-M78", '["mafia","other"]')).toBe(false);
    expect(isModelReference("opus", "")).toBe(false);
  });
});

describe("modelRouteId", () => {
  it("reads only a two-part JSON route", () => {
    expect(modelRouteId('["mafia","MiniMax-M78"]')).toBe("mafia/MiniMax-M78");
    expect(storedModelRoute("mafia/MiniMax-M78")).toBe('["mafia","MiniMax-M78"]');
    expect(storedModelRoute("openrouter/anthropic/claude")).toBe(
      '["openrouter","anthropic/claude"]',
    );
    for (const id of ["opus", "/model", "provider/"]) {
      expect(storedModelRoute(id)).toBeNull();
    }
    for (const reference of ["mafia/MiniMax-M78", '["one"]', '["a","b","c"]', '["a",', "[a/b"]) {
      expect(modelRouteId(reference)).toBeNull();
    }
  });
});
