import { Buffer } from "buffer";
import { describe, expect, it } from "vitest";
import { importProjectIconFromUrl } from "./import-project-icon";

const IMAGE = new Uint8Array([1, 2, 3, 4]);

function response(body: BodyInit, contentType: string): Response {
  return new Response(body, { headers: { "content-type": contentType } });
}

describe("project icon URL import", () => {
  it("turns a direct image URL into an upload payload", async () => {
    const source = await importProjectIconFromUrl("https://example.com/icon.png", async () =>
      response(IMAGE.buffer, "image/png"),
    );

    expect(source).toEqual({ type: "upload", data: Buffer.from(IMAGE).toString("base64") });
  });

  it("fetches a website icon on the client and returns an upload payload", async () => {
    const requested: string[] = [];
    const source = await importProjectIconFromUrl("https://example.com", async (input) => {
      const url = input.toString();
      requested.push(url);
      if (url === "https://example.com/") {
        return response('<link rel="icon" href="/brand.png">', "text/html");
      }
      return response(IMAGE.buffer, "image/png");
    });

    expect(requested).toEqual(["https://example.com/", "https://example.com/brand.png"]);
    expect(source.type).toBe("upload");
  });

  it("rejects non-HTTP URLs without fetching", async () => {
    let fetched = false;

    await expect(
      importProjectIconFromUrl("file:///etc/passwd", async () => {
        fetched = true;
        return response(IMAGE.buffer, "image/png");
      }),
    ).rejects.toThrow("URL must use HTTP or HTTPS without credentials");
    expect(fetched).toBe(false);
  });

  it("never fetches non-HTTP icon links declared by the page", async () => {
    const requested: string[] = [];
    const source = await importProjectIconFromUrl("https://example.com", async (input) => {
      const url = input.toString();
      requested.push(url);
      if (url === "https://example.com/") {
        return response(
          '<link rel="icon" href="file:///etc/passwd"><link rel="icon" href="https://user:pw@example.com/a.png">',
          "text/html",
        );
      }
      return response(IMAGE.buffer, "image/png");
    });

    expect(requested).toEqual(["https://example.com/", "https://example.com/favicon.ico"]);
    expect(source.type).toBe("upload");
  });
});

describe("project icon URL import failures", () => {
  it("rejects text that is not a URL", async () => {
    await expect(
      importProjectIconFromUrl("not a url", async () => response("", "text/plain")),
    ).rejects.toThrow("Enter a valid website or image URL");
  });

  it("reports the status of a failed download", async () => {
    await expect(
      importProjectIconFromUrl(
        "https://example.com/icon.png",
        async () => new Response("", { status: 404 }),
      ),
    ).rejects.toThrow("Download failed (404)");
  });

  it("refuses icons that are declared or turn out larger than 512 KB", async () => {
    await expect(
      importProjectIconFromUrl(
        "https://example.com/icon.png",
        async () =>
          new Response(IMAGE, {
            headers: { "content-type": "image/png", "content-length": "600000" },
          }),
      ),
    ).rejects.toThrow("Icon must be 512 KB or smaller");

    await expect(
      importProjectIconFromUrl("https://example.com/icon.png", async () =>
        response(new Uint8Array(512 * 1024 + 1), "image/png"),
      ),
    ).rejects.toThrow("Icon must be 512 KB or smaller");
  });

  it("skips SVG icons and reports the last failure when no icon downloads", async () => {
    const requested: string[] = [];
    const html = [
      '<link rel="icon" type="image/svg+xml" href="/logo.svg">',
      '<link rel="stylesheet" href="/app.css">',
      '<link rel="apple-touch-icon" href="/touch.png">',
    ].join("");

    await expect(
      importProjectIconFromUrl("https://example.com", async (input) => {
        const url = input.toString();
        requested.push(url);
        if (url === "https://example.com/") return response(html, "text/html; charset=utf-8");
        return new Response("", { status: url.endsWith("favicon.ico") ? 410 : 500 });
      }),
    ).rejects.toThrow("Download failed (410)");
    expect(requested).toEqual([
      "https://example.com/",
      "https://example.com/touch.png",
      "https://example.com/favicon.ico",
    ]);
  });
});
