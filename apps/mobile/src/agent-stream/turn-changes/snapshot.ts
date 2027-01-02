import { TurnCheckpointSchema } from "@ait/protocol/workspace-turn";
import { z } from "zod";
import type { PluginTimelineStreamItem, StreamItem } from "@/types/stream";

const snapshotSchema = z.object({
  files: z.array(
    z.object({
      path: z
        .string()
        .min(1)
        .refine(
          (path) =>
            !/^(?:[A-Za-z]:|[\\/])/.test(path) &&
            !path.split(/[\\/]/).some((component) => component === ".." || component === "."),
        ),
      added: z.boolean(),
      deleted: z.boolean(),
      additions: z.number().int().nonnegative(),
      deletions: z.number().int().nonnegative(),
      patch: z.string().optional(),
    }),
  ),
  // An unreadable checkpoint only costs its actions, not the recorded files.
  checkpoint: TurnCheckpointSchema.optional().catch(undefined),
});

export function isTurnSnapshot(item: StreamItem): item is PluginTimelineStreamItem {
  return item.kind === "plugin" && item.pluginId === "ait" && item.itemKind === "turn-changes";
}

export type TurnSnapshot = z.infer<typeof snapshotSchema> & { anchor: string };

const snapshots = new WeakMap<PluginTimelineStreamItem, TurnSnapshot | null>();

/** An empty snapshot is authoritative. An unavailable one falls back to tool calls. */
export function readTurnSnapshot(item: StreamItem): TurnSnapshot | null {
  if (!isTurnSnapshot(item) || item.version !== 1) return null;
  const existing = snapshots.get(item);
  if (existing !== undefined) return existing;
  const result = snapshotSchema.safeParse(item.data);
  const snapshot = result.success ? { anchor: item.id, ...result.data } : null;
  snapshots.set(item, snapshot);
  return snapshot;
}
