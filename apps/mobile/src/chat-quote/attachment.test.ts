import { describe, expect, it } from "vitest";
import { buildQuoteAttachment } from "./attachment";

describe("buildQuoteAttachment", () => {
  it("sends the passage as tagged text, titled by how it read on screen", () => {
    expect(
      buildQuoteAttachment(
        {
          text: "Use **the cache** here.\n\nIt is warm.",
          preview: "Use the cache here.\n\nIt is warm.",
        },
        "this-conversation",
      ),
    ).toEqual({
      kind: "quote",
      scopeKey: "this-conversation",
      attachment: {
        type: "text",
        mimeType: "text/plain",
        title: "Use the cache here.",
        text: "<quoted-text>\nUse **the cache** here.\n\nIt is warm.\n</quoted-text>",
      },
    });
  });

  it("titles fenced code by its first line, not by the fence", () => {
    const quote = buildQuoteAttachment(
      { text: "```sh\n# install\nnpm ci\n```", preview: "# install\nnpm ci" },
      "this-conversation",
    );

    expect(quote?.attachment.title).toBe("# install");
  });

  it("has nothing to attach for a passage of whitespace", () => {
    expect(buildQuoteAttachment({ text: " \n", preview: " \n" }, "this-conversation")).toBeNull();
  });
});
