import { p256 } from "@noble/curves/p256";
import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import type { DeviceSigner } from "@ait/client/internal/account-session";

async function openKey(id: string) {
  const storageKey = `ait.device.${id}`;
  const saved = await SecureStore.getItemAsync(storageKey);
  if (saved) return saved;
  const bytes = Crypto.getRandomValues(new Uint8Array(32));
  const key = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  p256.getPublicKey(key);
  await SecureStore.setItemAsync(storageKey, key, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  return key;
}

export function nativeDeviceSigner(id: string): DeviceSigner {
  let pending: Promise<string> | undefined;
  return {
    kind: "mobile",
    async sign(message) {
      const key = await (pending ??= openKey(id));
      return {
        publicKey: p256.getPublicKey(key, false),
        signature: p256.sign(message, key, { prehash: true }).toCompactRawBytes(),
      };
    },
  };
}
