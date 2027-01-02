import { SettingsCard, SettingsSelect } from "@/components/settings";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { toErrorMessage } from "@/utils/error-messages";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

export function GitWorktreesCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const { config, patchConfig } = useDaemonConfig(serverId);
  const subcommand = config?.gitWorktreeSubcommand;
  const [error, setError] = useState<string | null>(null);
  // The select shows a value without an option, set in the config of the host, by its name.
  const options = useMemo(
    () => [
      { value: "worktree", label: t("settings.host.workspaces.worktrees.gitDefault") },
      { value: "layerfs", label: "LayerFS" },
      { value: "cow", label: "cow" },
    ],
    [t],
  );
  const choose = useCallback(
    async (value: string) => {
      setError(null);
      if (value === subcommand) return;
      try {
        await patchConfig({ gitWorktreeSubcommand: value });
      } catch (cause) {
        setError(toErrorMessage(cause));
      }
    },
    [patchConfig, subcommand],
  );

  if (subcommand === undefined) return null;
  return (
    <SettingsCard>
      <SettingsSelect
        label={t("settings.host.workspaces.worktrees.title")}
        hint={t("settings.host.workspaces.worktrees.hint")}
        error={error}
        value={subcommand}
        options={options}
        onValueChange={choose}
        testID="host-page-worktrees"
      />
    </SettingsCard>
  );
}
