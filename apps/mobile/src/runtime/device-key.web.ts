import type { DeviceSigner } from "@ait/client/internal/account-session";

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** IndexedDB structured-clones CryptoKeys without exporting the private key. */
async function openKey(id: string): Promise<CryptoKeyPair> {
  const open = indexedDB.open("ait-device-keys", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("clients");
  const db = await result(open);
  try {
    const saved = await result<CryptoKeyPair | undefined>(
      db.transaction("clients").objectStore("clients").get(id),
    );
    if (saved) return saved;
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
      "sign",
      "verify",
    ]);
    await result(db.transaction("clients", "readwrite").objectStore("clients").add(key, id));
    return key;
  } finally {
    db.close();
  }
}

export function browserDeviceSigner(id: string): DeviceSigner | undefined {
  if (!globalThis.crypto?.subtle || typeof indexedDB === "undefined") return undefined;
  let pending: Promise<CryptoKeyPair> | undefined;
  return {
    kind: "web",
    async sign(message) {
      const key = await (pending ??= openKey(id));
      const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        key.privateKey,
        new Uint8Array(message),
      );
      return {
        publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", key.publicKey)),
        signature: new Uint8Array(signature),
      };
    },
  };
}
