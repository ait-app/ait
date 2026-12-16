export function formatPrTabLabel(prNumber: number | null, draftLabel?: string): string {
  if (prNumber === null) return "—";
  return draftLabel ? `${prNumber} · ${draftLabel}` : String(prNumber);
}
