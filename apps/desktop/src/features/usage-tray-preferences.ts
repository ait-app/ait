import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

type Preference = "pin" | "device";

export function createQuotaPreferences(directory: string) {
  const file = (key: Preference) => path.join(directory, `quota-${key}.json`);
  let pending = Promise.resolve();
  return {
    read(key: Preference): string | null {
      try {
        const value: unknown = JSON.parse(readFileSync(file(key), "utf8"));
        const limit = key === "device" ? 512 : 1100;
        if (typeof value === "string" && value.length > 0 && value.length <= limit) return value;
      } catch {}
      return null;
    },
    write(key: Preference, value: string | null): Promise<void> {
      const destination = file(key);
      pending = pending
        .catch(() => {})
        .then(async () => {
          await mkdir(directory, { recursive: true });
          await writeFile(destination + ".tmp", JSON.stringify(value), { mode: 0o600 });
          await rename(destination + ".tmp", destination);
        });
      return pending;
    },
  };
}
