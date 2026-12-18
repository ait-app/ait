import { describe, expect, it } from "vitest";
import {
  countModelSources,
  modelSource,
  partitionShownModels,
  toggleShownModel,
} from "./model-curation";

const id = (row: { id: string }) => row.id;

describe("model sources", () => {
  it("prefers the adapter's native provider over the id prefix", () => {
    // A gateway's native id can itself look like another service's id.
    expect(
      modelSource({
        id: "magpie/deepseek/deepseek-flash",
        metadata: { provider: "magpie", modelId: "deepseek/deepseek-flash" },
      }),
    ).toBe("magpie");
    expect(modelSource({ id: "huggingface/deepseek-ai/DeepSeek-V3" })).toBe("huggingface");
    expect(modelSource({ id: "opus" })).toBeNull();
  });

  it("counts services largest first and offers no filter for a single service", () => {
    expect(
      countModelSources([
        { id: "deepseek/a" },
        { id: "huggingface/x/a" },
        { id: "huggingface/x/b" },
        { id: "magpie/deepseek/a" },
      ]),
    ).toEqual([
      { source: "huggingface", count: 2 },
      { source: "deepseek", count: 1 },
      { source: "magpie", count: 1 },
    ]);
    expect(countModelSources([{ id: "deepseek/a" }, { id: "deepseek/b" }, { id: "opus" }])).toEqual(
      [],
    );
  });
});

describe("shown models", () => {
  it("appends a checked model and removes an unchecked one", () => {
    expect(toggleShownModel(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleShownModel(["a", "b"], "a")).toEqual(["b"]);
  });

  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];

  it("lists every model while nothing that still exists is picked", () => {
    for (const shown of [undefined, [], ["gone"]]) {
      expect(partitionShownModels(rows, shown, "a", id)).toEqual({ primary: rows, folded: [] });
    }
  });

  it("lists picked models in pick order and folds the rest", () => {
    expect(partitionShownModels(rows, ["c", "gone", "a"], "a", id)).toEqual({
      primary: [{ id: "c" }, { id: "a" }],
      folded: [{ id: "b" }, { id: "d" }],
    });
  });

  it("keeps the selected model in view when it was not picked", () => {
    expect(partitionShownModels(rows, ["c"], "d", id)).toEqual({
      primary: [{ id: "c" }, { id: "d" }],
      folded: [{ id: "a" }, { id: "b" }],
    });
  });
});
