import type { ComboboxOption } from "@/components/ui/combobox";

/**
 * A picker row for a branch the host listed. The host matches a filter against the short name
 * and accepts it written as a reference; the picker filters again on its own, so each row
 * answers to the same spellings and a host match is never dropped on the client.
 */
export function branchOption(name: string): ComboboxOption {
  return {
    id: name,
    label: name,
    searchTerms: [`origin/${name}`, `refs/heads/${name}`, `refs/remotes/origin/${name}`],
  };
}
