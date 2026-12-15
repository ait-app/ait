import { botPanelRegistration } from "@/panels/bot-panel";
import { browserPanelRegistration } from "@/desktop/browser/panel";
import { agentPanelRegistration } from "@/panels/agent-panel";
import {
  changesTreePanelRegistration,
  commitDiffPanelRegistration,
  turnFileDiffPanelRegistration,
  workingDiffPanelRegistration,
} from "@/panels/diff-panel";
import { draftPanelRegistration } from "@/panels/draft-panel";
import { filePanelRegistration } from "@/panels/file-panel";
import { filesPanelRegistration } from "@/panels/files-panel";
import { newTabPanelRegistration } from "@/panels/new-tab-panel";
import { workspaceSettingsPanelRegistration } from "@/panels/workspace-settings-panel";
import { notebookPanelRegistration } from "@/panels/notebook-panel";
import { registerPanel } from "@/panels/panel-registry";
import { providerSubagentPanelRegistration } from "@/panels/provider-subagent-panel";
import { pullRequestPanelRegistration } from "@/panels/pull-request-panel";
import { schedulePanelRegistration } from "@/panels/schedule-panel";
import { setupPanelRegistration } from "@/panels/setup-panel";
import { terminalPanelRegistration } from "@/panels/terminal-panel";

let panelsRegistered = false;

export function ensurePanelsRegistered(): void {
  if (panelsRegistered) {
    return;
  }
  registerPanel(draftPanelRegistration);
  registerPanel(newTabPanelRegistration);
  registerPanel(agentPanelRegistration);
  registerPanel(providerSubagentPanelRegistration);
  registerPanel(setupPanelRegistration);
  registerPanel(terminalPanelRegistration);
  registerPanel(browserPanelRegistration);
  registerPanel(filePanelRegistration);
  registerPanel(filesPanelRegistration);
  registerPanel(pullRequestPanelRegistration);
  registerPanel(schedulePanelRegistration);
  registerPanel(botPanelRegistration);
  registerPanel(notebookPanelRegistration);
  registerPanel(workspaceSettingsPanelRegistration);
  registerPanel(commitDiffPanelRegistration);
  registerPanel(turnFileDiffPanelRegistration);
  registerPanel(workingDiffPanelRegistration);
  registerPanel(changesTreePanelRegistration);

  panelsRegistered = true;
}
