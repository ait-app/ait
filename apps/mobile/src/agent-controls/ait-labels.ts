import type { TFunction } from "i18next";
import type { AgentMode, AgentPermissionRequest } from "@ait/protocol/agent-types";
import { agentControls } from "@/i18n/resources/en/agent-controls";

// Hosts supply English display strings. Translate only the built-in wording so a
// custom label, a path or an additional host warning is never lost.
const original = agentControls.ait;

export function aitModeLabel(mode: { id: string; label?: string | null }, t: TFunction) {
  if (mode.id === "review" && mode.label === original.review) return t("agentControls.ait.review");
  if (mode.id === "read-only" && mode.label === original.readOnly)
    return t("agentControls.ait.readOnly");
  if (mode.id === "acceptEdits" && mode.label === original.autoEdit)
    return t("agentControls.ait.autoEdit");
  if (mode.id === "yolo" && mode.label === original.yolo) return t("agentControls.ait.yolo");
  return undefined;
}

export function aitModeDescription(mode: AgentMode, t: TFunction) {
  if (mode.id === "review" && mode.description === original.reviewDescription)
    return t("agentControls.ait.reviewDescription");
  if (mode.id === "read-only" && mode.description === original.readOnlyDescription)
    return t("agentControls.ait.readOnlyDescription");
  if (mode.id === "plan" && mode.description === original.planDescription)
    return t("agentControls.ait.planDescription");
  if (mode.id === "acceptEdits" && mode.description === original.acceptEditsDescription)
    return t("agentControls.ait.acceptEditsDescription");
  if (mode.id === "yolo" && mode.description === original.yoloDescription)
    return t("agentControls.ait.yoloDescription");
  return mode.description;
}

export function permissionPresentation(request: AgentPermissionRequest, t: TFunction) {
  if (request.provider !== "ait-agent" || request.kind !== "tool") return request;

  let { title, description } = request;
  if (request.name === "write_file" && title === original.createFile)
    title = t("agentControls.ait.createFile");
  if (request.name === "edit_file") {
    if (title === original.editFile) title = t("agentControls.ait.editFile");
    if (title === original.replaceFile) title = t("agentControls.ait.replaceFile");
  }
  if (request.name === "bash") {
    if (title === original.runBash) title = t("agentControls.ait.runBash");
    if (description === original.bashWarning) description = t("agentControls.ait.bashWarning");
  }

  const actions = request.actions?.map((action) => {
    if (
      action.id === "allow" &&
      action.behavior === "allow" &&
      action.label === original.approveOnce
    )
      return { ...action, label: t("agentControls.ait.approveOnce") };
    if (action.id === "deny" && action.behavior === "deny" && action.label === "Deny")
      return { ...action, label: t("agentStream.permission.deny") };
    return action;
  });
  return { title, description, actions };
}
