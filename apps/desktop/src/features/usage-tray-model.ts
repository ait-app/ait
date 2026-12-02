import { z } from "zod";
import { QuotaLocaleSchema, quotaNativeText, quotaWindowLabel } from "./usage-tray-i18n.js";

const label = z.string().max(512);
const optionalNumber = z.number().finite().nullable().optional();
const windowSchema = z.object({
  id: label,
  // Antigravity joins two native labels of up to 256 bytes with " · ".
  label: z.string().max(515),
  shortLabel: label.optional(),
  usedPct: optionalNumber,
  remainingPct: optionalNumber,
  resetsAt: label.nullable().optional(),
});
const balanceSchema = z.object({
  id: label,
  label,
  used: optionalNumber,
  remaining: optionalNumber,
  limit: optionalNumber,
  unit: z.enum(["usd", "cny", "credits", "requests", "tokens"]),
  resetsAt: label.nullable().optional(),
});
const providerIdentity = z.object({ providerId: label.min(1), displayName: label });
const providerSchema = providerIdentity.extend({
  status: z.enum(["available", "unavailable", "error"]),
  planLabel: label.nullish(),
  fetchedAt: label.nullish(),
  // The Antigravity adapter can return 512 quota buckets across its model groups.
  windows: z.array(windowSchema).max(512),
  balances: z.array(balanceSchema).max(50).optional(),
});
const hostIdentity = z.object({ serverId: label.min(1), label });
const hostSchema = hostIdentity.extend({
  failure: z
    .enum(["timeout", "disconnected", "denied", "invalid", "requestFailed", "unsupported"])
    .optional(),
  status: z.enum(["ready", "loading", "error", "unsupported"]),
  observedAt: z.number().nonnegative().finite().optional(),
  providers: z.array(providerSchema).max(100),
});
export const UsageTraySnapshotSchema = z.object({
  locale: QuotaLocaleSchema.optional(),
  hosts: z.array(hostSchema).max(1000),
});
const failedHost = hostIdentity.transform((host) => ({
  ...host,
  failure: "invalid" as const,
  status: "error" as const,
  providers: [],
}));
const failedProvider = providerIdentity.transform((provider) => ({
  ...provider,
  status: "error" as const,
  windows: [],
}));
const providerUpdate = z.union([providerSchema, failedProvider]).nullable().catch(null);
const hostUpdate = hostSchema.extend({
  providers: z
    .array(providerUpdate)
    .max(100)
    .refine(
      (providers) => providers.length === 0 || providers.some((provider) => provider !== null),
    )
    .transform((providers) => providers.filter((provider) => provider !== null)),
});
export const UsageTrayUpdateSchema = z.union([
  UsageTraySnapshotSchema.extend({ hosts: z.array(z.union([hostUpdate, failedHost])).max(1000) }),
  z.strictObject({ locale: QuotaLocaleSchema }),
]);
export type UsageTraySnapshot = z.infer<typeof UsageTraySnapshotSchema>;
export type QuotaWindow = z.infer<typeof windowSchema>;
export interface QuotaReport {
  id: string;
  hostId: string;
  hostName: string;
  providerName: string;
  plan: string | null;
  status: string;
  fetchedAt: string | null;
  observedAt?: number;
  failure?: string;
  windows: QuotaWindow[];
  balances: z.infer<typeof balanceSchema>[];
}
export interface QuotaSnapshot {
  locale: string;
  updatedAt: number;
  pinnedId: string | null;
  pinNotice: string | null;
  reports: QuotaReport[];
  hostCount: number;
}

function missingPinNotice(
  pinnedId: string,
  hosts: UsageTraySnapshot["hosts"],
  updatedAt: number,
): string {
  if (!updatedAt) return "connecting";
  // Preferences store the same [host, provider] tuple used for report IDs.
  let identity: unknown;
  try {
    identity = JSON.parse(pinnedId);
  } catch {
    return "unavailable";
  }
  if (!Array.isArray(identity) || typeof identity[0] !== "string") return "unavailable";
  const host = hosts.find((candidate) => candidate.serverId === identity[0]);
  if (!host) return "pinnedOffline";
  return host.status === "ready" ? "unavailable" : (host.failure ?? host.status);
}

export function quotaSnapshot(
  snapshot: UsageTraySnapshot,
  pinnedId: string | null,
  now: number,
): QuotaSnapshot {
  const locale = snapshot.locale ?? "en";
  const hosts = [...new Map(snapshot.hosts.map((host) => [host.serverId, host])).values()];
  const reports = hosts.flatMap((host): QuotaReport[] => {
    if (host.status !== "ready" || !host.providers.length) {
      return [
        {
          id: JSON.stringify([host.serverId, ""]),
          hostId: host.serverId,
          hostName: host.label,
          providerName: "",
          plan: null,
          status: host.status === "ready" ? "unavailable" : host.status,
          fetchedAt: null,
          observedAt: host.observedAt,
          failure: host.failure,
          windows: [],
          balances: [],
        },
      ];
    }
    return [
      ...new Map(host.providers.map((provider) => [provider.providerId, provider])).values(),
    ].map((provider) => ({
      id: JSON.stringify([host.serverId, provider.providerId]),
      hostId: host.serverId,
      hostName: host.label,
      providerName: provider.displayName,
      plan: provider.planLabel ?? null,
      observedAt: host.observedAt,
      status: provider.status,
      fetchedAt: provider.fetchedAt ?? null,
      windows:
        provider.status === "available"
          ? provider.windows.map((window) => ({
              ...window,
              label: quotaWindowLabel(provider.providerId, window, locale),
            }))
          : [],
      balances:
        provider.status === "available"
          ? (provider.balances ?? []).map((balance) => ({
              ...balance,
              label: quotaNativeText(balance.label, locale),
            }))
          : [],
    }));
  });
  const pinNotice =
    pinnedId && !reports.some((report) => report.id === pinnedId)
      ? missingPinNotice(pinnedId, hosts, now)
      : null;
  return { locale, updatedAt: now, pinnedId, pinNotice, reports, hostCount: hosts.length };
}
