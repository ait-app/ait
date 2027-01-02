import { useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

// A window can replace the Tasks tree when the layout changes. Keep only
// navigation identifiers here. Content must be resolved under the current login.
const locations = new WeakMap<QueryClient, Map<string, unknown>>();
export function useGithubLocation<T>(key: string, initial: T) {
  const client = useQueryClient();
  let entries = locations.get(client);
  if (!entries) {
    entries = new Map();
    locations.set(client, entries);
  }
  const memory = entries;
  const [value, update] = useState<T>(() => (memory.get(key) as T | undefined) ?? initial);
  return [
    value,
    (next: T) => {
      if (next === undefined) memory.delete(key);
      else memory.set(key, next);
      update(next);
    },
  ] as const;
}
