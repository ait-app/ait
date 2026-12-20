import { useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useHostChooser } from "@/hosts/host-chooser";
import { ArchivedWorkspacesSheet } from "./archived-workspaces-sheet";

export function useArchivedWorkspacesSheet(): { open: () => void; sheet: ReactNode } {
  const { t } = useTranslation();
  const chooseHost = useHostChooser();
  const [serverId, setServerId] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);

  const open = useCallback(() => {
    chooseHost({
      title: t("workspace.archivedList.title"),
      onChooseHost: (chosenServerId) => {
        setServerId(chosenServerId);
        setVisible(true);
      },
    });
  }, [chooseHost, t]);

  const close = useCallback(() => setVisible(false), []);

  return {
    open,
    sheet: <ArchivedWorkspacesSheet visible={visible} serverId={serverId} onClose={close} />,
  };
}
