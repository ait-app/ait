import "fake-indexeddb/auto";
import { expect, it } from "vitest";
import { browserDeviceSigner } from "./device-key.web";

it("retains a browser installation's key and signs only the requested message", async () => {
  const proof = new TextEncoder().encode("ait-device-v1\nticket\nsession\nmain");
  const first = await browserDeviceSigner("test")!.sign(proof);
  const second = await browserDeviceSigner("test")!.sign(proof);
  expect(first.publicKey).toEqual(second.publicKey);
  expect(first.publicKey).not.toEqual((await browserDeviceSigner("other")!.sign(proof)).publicKey);
  const key = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(first.publicKey),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const verify = (data: Uint8Array) =>
    crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      new Uint8Array(second.signature),
      new Uint8Array(data),
    );
  expect(await verify(proof)).toBe(true);
  expect(await verify(new Uint8Array([0]))).toBe(false);
});
