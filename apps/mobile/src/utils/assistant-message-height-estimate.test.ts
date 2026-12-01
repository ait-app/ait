import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_CONTENT_MAX_WIDTH } from "@/styles/theme";
import {
  clearAssistantMessageHeightEstimateCache,
  estimateAssistantMessageHeightFromCache,
  setAssistantMessageHeight,
} from "./assistant-message-height-estimate";
describe("assistant message height estimate", () => {
  beforeEach(() => {
    clearAssistantMessageHeightEstimateCache();
  });

  it("uses a whole-message measurement only at the measured width", () => {
    setAssistantMessageHeight({
      markdown: "First\n\nSecond",
      width: DEFAULT_CONTENT_MAX_WIDTH,
      height: 97,
    });
    expect(
      estimateAssistantMessageHeightFromCache({
        markdown: "First\n\nSecond",
        contentMaxWidth: DEFAULT_CONTENT_MAX_WIDTH,
      }),
    ).toBe(97);
    expect(
      estimateAssistantMessageHeightFromCache({
        markdown: "First\n\nSecond",
        contentMaxWidth: 1600,
      }),
    ).toBeNull();
  });
});

it("scopes measured Markdown images to their host and workspace", () => {
  const markdown = "![local](image.png)";
  const imageContext = { serverId: "one", workspaceRoot: "/repo" };
  setAssistantMessageHeight({ markdown, width: 600, height: 900, imageContext });
  expect(
    estimateAssistantMessageHeightFromCache({ markdown, contentMaxWidth: 600, imageContext }),
  ).toBe(900);
  expect(
    estimateAssistantMessageHeightFromCache({
      markdown,
      contentMaxWidth: 600,
      imageContext: { ...imageContext, serverId: "two" },
    }),
  ).not.toBe(900);
});

describe("assistant message height estimate input guards", () => {
  beforeEach(() => {
    clearAssistantMessageHeightEstimateCache();
  });

  it("ignores unusable heights, widths and empty messages", () => {
    const width = DEFAULT_CONTENT_MAX_WIDTH;
    expect(setAssistantMessageHeight({ markdown: "Text", width, height: 0 })).toBeNull();
    expect(setAssistantMessageHeight({ markdown: "Text", width, height: Number.NaN })).toBeNull();
    expect(setAssistantMessageHeight({ markdown: "Text", width: 0, height: 40 })).toBeNull();
    expect(setAssistantMessageHeight({ markdown: "Text", width: Infinity, height: 40 })).toBeNull();
    expect(setAssistantMessageHeight({ markdown: "", width, height: 40 })).toBeNull();
    expect(
      estimateAssistantMessageHeightFromCache({ markdown: "", contentMaxWidth: width }),
    ).toBeNull();
  });

  it("rounds the stored height up to whole pixels", () => {
    const width = DEFAULT_CONTENT_MAX_WIDTH;
    expect(setAssistantMessageHeight({ markdown: "Text", width, height: 40.2 })).toBe(41);
    expect(
      estimateAssistantMessageHeightFromCache({ markdown: "Text", contentMaxWidth: width }),
    ).toBe(41);
  });
});
