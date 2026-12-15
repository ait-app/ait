import { lazy, Suspense } from "react";
import invariant from "tiny-invariant";
import { usePaneContext, usePaneFocus } from "@/panels/pane-context";
import { workspaceSettingsPanelPresentation } from "@/panels/panel-presentations";
import { definePanel } from "@/panels/panel-registry";

const WorkspaceSettingsScreen = lazy(() =>
  import("@/screens/workspace/workspace-settings-screen").then((module) => ({
    default: module.WorkspaceSettingsScreen,
  })),
);

function WorkspaceSettingsPanel() {
  const { serverId, workspaceId, target, openTab } = usePaneContext();
  const { isInteractive } = usePaneFocus();
  invariant(target.kind === "settings", "WorkspaceSettingsPanel requires settings target");
  return (
    <Suspense fallback={null}>
      <WorkspaceSettingsScreen
        key={JSON.stringify([serverId, workspaceId])}
        serverId={serverId}
        workspaceId={workspaceId}
        botFocusRequestId={target.botFocusRequestId}
        interactive={isInteractive}
        onOpenChat={() => openTab({ kind: "bot" })}
      />
    </Suspense>
  );
}

export const workspaceSettingsPanelRegistration = definePanel("settings", {
  component: WorkspaceSettingsPanel,
  presentation: workspaceSettingsPanelPresentation,
});
