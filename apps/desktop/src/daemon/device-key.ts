import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { safeStorage } from "electron";
import type { DeviceSigner } from "@ait/client/internal/account-session";

async function openKey(directory: string, installationId?: string) {
  const file = path.join(
    directory,
    installationId ? `device-key.${installationId}.p256` : "device-key.p256",
  );
  try {
    const encrypted = await readFile(file);
    return createPrivateKey(safeStorage.decryptString(encrypted));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  await mkdir(directory, { recursive: true });
  await writeFile(file, safeStorage.encryptString(pem), { mode: 0o600, flag: "wx" });
  return privateKey;
}

/** Without an OS key store, remain an unverified client. Never persist plaintext keys. */
export function desktopDeviceSigner(
  directory: string,
  installationId?: string,
): DeviceSigner | undefined {
  if (
    !safeStorage.isEncryptionAvailable() ||
    (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")
  )
    return undefined;
  let pending: ReturnType<typeof openKey> | undefined;
  return {
    kind: "desktop",
    async sign(message) {
      const key = await (pending ??= openKey(directory, installationId));
      const { x, y } = createPublicKey(key).export({ format: "jwk" });
      if (!x || !y) throw new Error("Invalid device public key.");
      return {
        publicKey: Buffer.concat([
          Buffer.from([4]),
          Buffer.from(x, "base64url"),
          Buffer.from(y, "base64url"),
        ]),
        signature: sign("sha256", message, { key, dsaEncoding: "ieee-p1363" }),
      };
    },
  };
}
