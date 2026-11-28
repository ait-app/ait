import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import { isWeb } from "@/constants/platform";
import { GITHUB_PRIVATE_KEY_BYTES, validGithubPrivateKey } from "./github-channel-model";

export async function pickGithubPrivateKey(): Promise<{ name: string; pem: string } | null> {
  // The attachment picker copies Desktop files to managed attachments. Keys are read here
  // directly and the native picker's temporary copy is removed, even on a rejected import.
  const result = await DocumentPicker.getDocumentAsync({
    multiple: false,
    copyToCacheDirectory: !isWeb,
    base64: false,
  });
  const asset = result.assets?.[0];
  if (!asset) return null;

  const cache = isWeb ? null : new File(asset.uri);
  try {
    const file = asset.file ?? cache;
    if (!file || !/\.pem$/i.test(asset.name) || file.size > GITHUB_PRIVATE_KEY_BYTES) {
      throw new Error("invalidPrivateKey");
    }
    const pem = await file.text();
    if (!validGithubPrivateKey(pem)) throw new Error("invalidPrivateKey");
    return { name: asset.name, pem };
  } finally {
    if (cache?.uri.startsWith(Paths.cache.uri)) cache.delete();
    if (isWeb && asset.uri.startsWith("blob:")) URL.revokeObjectURL(asset.uri);
  }
}
