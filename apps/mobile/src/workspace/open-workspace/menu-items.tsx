import { useCallback, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { PanelsTopLeft } from "lucide-react-native";
import { withUnistyles } from "react-native-unistyles";
import { ContextMenuItem } from "@/components/ui/context-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { OpenWorkspaceInNewWindowMenuItem } from "@/workspace/open-in-new-window/menu-item";

const ThemedWorkspaceIcon = withUnistyles(PanelsTopLeft);
const leadingIcon = <ThemedWorkspaceIcon size={14} uniProps={mutedIconColorMapping} />;

/**
 * The jump items a list row offers for the workspace it belongs to: open it here, or in a new
 * window on desktop. A row whose workspace is unknown (archived, or an old schedule that only
 * kept a directory) still shows "Open workspace", disabled, so the menu keeps its shape.
 */
export function OpenWorkspaceMenuItems({
  serverId,
  workspaceId,
  surface,
  testIDPrefix,
}: {
  serverId: string;
  workspaceId: string | null | undefined;
  surface: "context" | "dropdown";
  testIDPrefix: string;
}): ReactElement {
  const { t } = useTranslation();
  const MenuItem = surface === "context" ? ContextMenuItem : DropdownMenuItem;
  const id = workspaceId?.trim() || null;
  const open = useCallback(() => {
    if (id) navigateToWorkspace({ serverId, workspaceId: id });
  }, [serverId, id]);

  return (
    <>
      <MenuItem
        testID={`${testIDPrefix}-open-workspace`}
        leading={leadingIcon}
        disabled={!id}
        description={id ? undefined : t("workspace.open.unavailable")}
        onSelect={open}
      >
        {t("workspace.open.action")}
      </MenuItem>
      {id ? (
        <OpenWorkspaceInNewWindowMenuItem
          surface={surface}
          serverId={serverId}
          workspaceId={id}
          testID={`${testIDPrefix}-open-new-window`}
        />
      ) : null}
    </>
  );
}
