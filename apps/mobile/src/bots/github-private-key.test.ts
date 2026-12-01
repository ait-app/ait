import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pickGithubPrivateKey } from "./github-private-key";

const PEM =
  "-----BEGIN PRIVATE KEY-----\nMIIBVQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----";

const env = vi.hoisted(() => ({
  web: false,
  getDocumentAsync: vi.fn(),
  fileText: new Map<string, string>(),
  fileSize: new Map<string, number>(),
  deleted: [] as string[],
}));

vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return env.web;
  },
}));
vi.mock("expo-document-picker", () => ({ getDocumentAsync: env.getDocumentAsync }));
vi.mock("expo-file-system", () => ({
  Paths: { cache: { uri: "file:///cache/" } },
  File: class {
    constructor(readonly uri: string) {}
    get size() {
      return env.fileSize.get(this.uri) ?? env.fileText.get(this.uri)?.length ?? 0;
    }
    async text() {
      return env.fileText.get(this.uri) ?? "";
    }
    delete() {
      env.deleted.push(this.uri);
    }
  },
}));

function pick(asset: { name: string; uri: string; file?: unknown } | null) {
  env.getDocumentAsync.mockResolvedValueOnce(
    asset ? { canceled: false, assets: [asset] } : { canceled: true, assets: null },
  );
}

beforeEach(() => {
  env.web = false;
  env.fileText.clear();
  env.fileSize.clear();
  env.deleted = [];
  env.getDocumentAsync.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("native picker", () => {
  it("returns null when the user cancels the picker", async () => {
    pick(null);
    await expect(pickGithubPrivateKey()).resolves.toBeNull();
    expect(env.getDocumentAsync).toHaveBeenCalledWith({
      multiple: false,
      copyToCacheDirectory: true,
      base64: false,
    });
  });

  it("reads a valid key and removes the picker's cached copy", async () => {
    env.fileText.set("file:///cache/app.pem", PEM);
    pick({ name: "app.pem", uri: "file:///cache/app.pem" });

    await expect(pickGithubPrivateKey()).resolves.toEqual({ name: "app.pem", pem: PEM });
    expect(env.deleted).toEqual(["file:///cache/app.pem"]);
  });

  it("keeps a picked file outside the cache directory", async () => {
    env.fileText.set("file:///documents/app.PEM", PEM);
    pick({ name: "app.PEM", uri: "file:///documents/app.PEM" });

    await expect(pickGithubPrivateKey()).resolves.toEqual({ name: "app.PEM", pem: PEM });
    expect(env.deleted).toEqual([]);
  });

  it("rejects a file without the .pem extension and still removes the cached copy", async () => {
    env.fileText.set("file:///cache/app.txt", PEM);
    pick({ name: "app.txt", uri: "file:///cache/app.txt" });

    await expect(pickGithubPrivateKey()).rejects.toThrow("invalidPrivateKey");
    expect(env.deleted).toEqual(["file:///cache/app.txt"]);
  });

  it("rejects an oversized file before reading it", async () => {
    env.fileText.set("file:///cache/big.pem", PEM);
    env.fileSize.set("file:///cache/big.pem", 16 * 1024 + 1);
    pick({ name: "big.pem", uri: "file:///cache/big.pem" });

    await expect(pickGithubPrivateKey()).rejects.toThrow("invalidPrivateKey");
    expect(env.deleted).toEqual(["file:///cache/big.pem"]);
  });

  it("rejects a .pem file whose content is not a private key", async () => {
    env.fileText.set(
      "file:///cache/cert.pem",
      "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----",
    );
    pick({ name: "cert.pem", uri: "file:///cache/cert.pem" });

    await expect(pickGithubPrivateKey()).rejects.toThrow("invalidPrivateKey");
    expect(env.deleted).toEqual(["file:///cache/cert.pem"]);
  });
});

describe("web picker", () => {
  it("reads the browser file and revokes its blob URL", async () => {
    env.web = true;
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const file = { size: PEM.length, text: async () => PEM };
    pick({ name: "key.pem", uri: "blob:https://app.test/1", file });

    await expect(pickGithubPrivateKey()).resolves.toEqual({ name: "key.pem", pem: PEM });
    expect(env.getDocumentAsync).toHaveBeenCalledWith(
      expect.objectContaining({ copyToCacheDirectory: false }),
    );
    expect(revoke).toHaveBeenCalledWith("blob:https://app.test/1");
    expect(env.deleted).toEqual([]);
  });

  it("rejects a picked asset that carries no browser file", async () => {
    env.web = true;
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    pick({ name: "key.pem", uri: "data:text/plain,abc" });

    await expect(pickGithubPrivateKey()).rejects.toThrow("invalidPrivateKey");
    expect(revoke).not.toHaveBeenCalled();
  });
});
