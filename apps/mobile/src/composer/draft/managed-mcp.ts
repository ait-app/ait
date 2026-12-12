import { useMemo, useState } from "react";
import { mcpProjectDefault, useMcpServers } from "@/hooks/use-mcp-servers";

interface Selection {
  draftKey: string;
  serverId: string;
  projectId: string;
  overrides: Record<string, boolean>;
}

export function useDraftMcpServers({
  serverId,
  draftKey,
  projectId,
  provider,
}: {
  serverId: string;
  draftKey: string;
  projectId: string | null | undefined;
  provider: string | null;
}) {
  const inventory = useMcpServers(serverId, Boolean(projectId));
  const servers = inventory.isEnabled ? inventory.data?.servers : undefined;
  const [selection, setSelection] = useState<Selection | null>(null);

  return useMemo(() => {
    if (!projectId || !provider || !servers?.length) return undefined;
    const selected =
      selection?.draftKey === draftKey &&
      selection.serverId === serverId &&
      selection.projectId === projectId
        ? selection.overrides
        : {};
    // Only submit explicit changes for compatible servers still present on this Host.
    // All untouched defaults remain under the daemon's control on launch and resume.
    const overrides: Record<string, boolean> = {};
    const items = servers.map(({ id, name, type, providers, scope }) => {
      const available = providers.includes(provider);
      const defaultEnabled = mcpProjectDefault(scope, projectId);
      const enabled = available && (selected[id] ?? defaultEnabled);
      if (available && enabled !== defaultEnabled) overrides[id] = enabled;
      return { id, name, type, available, defaultEnabled, enabled };
    });
    return {
      items,
      overrides: Object.keys(overrides).length ? overrides : undefined,
      reset: () => setSelection(null),
      toggle: (id: string) => {
        const item = items.find((entry) => entry.id === id);
        if (!item?.available) return;
        const next = { ...selected };
        if (item.enabled === item.defaultEnabled) next[id] = !item.enabled;
        else delete next[id];
        setSelection({ draftKey, serverId, projectId, overrides: next });
      },
    };
  }, [draftKey, projectId, provider, selection, serverId, servers]);
}

export type DraftMcpServers = NonNullable<ReturnType<typeof useDraftMcpServers>>;
