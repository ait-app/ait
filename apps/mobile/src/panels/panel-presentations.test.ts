import { describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import {
  botPanelPresentation,
  changesTreePanelPresentation,
  filesPanelPresentation,
  notebookPanelPresentation,
  workspaceSettingsPanelPresentation,
  pullRequestPanelPresentation,
  schedulePanelPresentation,
  workingDiffPanelPresentation,
} from "@/panels/panel-presentations";

const presentations = {
  bot: botPanelPresentation,
  files: filesPanelPresentation,
  pullRequest: pullRequestPanelPresentation,
  schedule: schedulePanelPresentation,
  notebook: notebookPanelPresentation,
  settings: workspaceSettingsPanelPresentation,
  workingDiff: workingDiffPanelPresentation,
  changesTree: changesTreePanelPresentation,
};

/** Records the key a presentation asks for instead of translating it. */
const key = ((value: string) => value) as never;

describe("panel presentations", () => {
  it.each(Object.entries(presentations))(
    "gives the %s panel a translated label, subtitle and tooltip",
    (_name, presentation) => {
      for (const field of ["label", "subtitle", "tooltip"] as const) {
        const requested = presentation[field](key) as string;
        const text = presentation[field](i18n.t);

        expect(text).not.toBe(requested);
        expect(text.trim()).not.toBe("");
      }
      expect(presentation.icon).toBeTruthy();
    },
  );

  it("tells the working diff and the changes tree apart by label only", () => {
    expect(workingDiffPanelPresentation.label(i18n.t)).not.toBe(
      changesTreePanelPresentation.label(i18n.t),
    );
    expect(workingDiffPanelPresentation.subtitle(i18n.t)).toBe(
      changesTreePanelPresentation.subtitle(i18n.t),
    );
    expect(workingDiffPanelPresentation.icon).toBe(changesTreePanelPresentation.icon);
  });
});
