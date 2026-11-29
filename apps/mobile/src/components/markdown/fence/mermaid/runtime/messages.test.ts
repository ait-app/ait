import { describe, expect, it } from "vitest";
import {
  parseMermaidRuntimeMessage,
  parseMermaidRuntimeRenderMessage,
  serializeMermaidRuntimeRenderMessage,
} from "./messages";

const render = {
  type: "render",
  revision: 3,
  source: "graph TD\nA-->B",
  colorScheme: "dark",
  interactive: true,
} as const;

describe("render requests sent to the Mermaid runtime", () => {
  it("accepts a complete request and drops fields the runtime does not know", () => {
    expect(parseMermaidRuntimeRenderMessage({ ...render, extra: "ignored" })).toEqual(render);
  });

  it.each([
    ["a non-object", "render"],
    ["null", null],
    ["another message type", { ...render, type: "rendered" }],
    ["a fractional revision", { ...render, revision: 1.5 }],
    ["a string revision", { ...render, revision: "3" }],
    ["a missing source", { ...render, source: undefined }],
    ["an unknown colour scheme", { ...render, colorScheme: "sepia" }],
    ["a non-boolean interactive flag", { ...render, interactive: "yes" }],
  ])("rejects %s", (_label, value) => {
    expect(parseMermaidRuntimeRenderMessage(value)).toBeNull();
  });

  it("cannot close the script element it is injected into", () => {
    const source = 'A["</script><script>alert(1)</script>"]';
    const payload = serializeMermaidRuntimeRenderMessage({ ...render, source });
    expect(payload).not.toContain("</script");
    expect(JSON.parse(payload)).toEqual({ ...render, source });
  });

  it("escapes a closing script tag whatever its letter case", () => {
    const payload = serializeMermaidRuntimeRenderMessage({
      ...render,
      source: "</SCRIPT></ScRiPt>",
    });
    expect(payload).not.toMatch(/<\/script/i);
  });
});

describe("messages received from the Mermaid runtime", () => {
  it("recognises the bridge handshake", () => {
    expect(parseMermaidRuntimeMessage({ type: "bridgeReady", noise: 1 })).toEqual({
      type: "bridgeReady",
    });
  });

  it("recognises a render failure for a revision", () => {
    expect(parseMermaidRuntimeMessage({ type: "renderError", revision: 7 })).toEqual({
      type: "renderError",
      revision: 7,
    });
  });

  it("recognises a rendered diagram with its measured size", () => {
    const rendered = {
      type: "rendered",
      revision: 2,
      source: "graph TD",
      colorScheme: "light",
      height: 120.5,
      width: 300,
    };
    expect(parseMermaidRuntimeMessage({ ...rendered, svg: "<svg/>" })).toEqual(rendered);
  });

  it.each([
    ["a string", "bridgeReady"],
    ["null", null],
    ["a message with no type", { revision: 1 }],
    ["an unknown type", { type: "resize", revision: 1 }],
    ["a failure with a fractional revision", { type: "renderError", revision: 0.5 }],
    [
      "a rendered diagram with an infinite height",
      {
        type: "rendered",
        revision: 1,
        source: "",
        colorScheme: "dark",
        height: Infinity,
        width: 1,
      },
    ],
    [
      "a rendered diagram with a NaN width",
      { type: "rendered", revision: 1, source: "", colorScheme: "dark", height: 1, width: NaN },
    ],
    [
      "a rendered diagram with an unknown colour scheme",
      { type: "rendered", revision: 1, source: "", colorScheme: "blue", height: 1, width: 1 },
    ],
    [
      "a rendered diagram without its source",
      { type: "rendered", revision: 1, colorScheme: "dark", height: 1, width: 1 },
    ],
  ])("rejects %s", (_label, value) => {
    expect(parseMermaidRuntimeMessage(value)).toBeNull();
  });
});
