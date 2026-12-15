import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";
import { i18n } from "@/i18n/i18next";
import { scheduleModeLabel, scheduleThinkingLabel } from "./schedule-control-labels";

/** Marks schedule translations so a test can tell them from a provider's own label. */
const t = vi.fn((key: string) =>
  key.startsWith("schedules.") ? `«${key}»` : i18n.t(key),
) as unknown as TFunction & ReturnType<typeof vi.fn>;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  t.mockClear();
});

describe("scheduleModeLabel", () => {
  it.each([
    ["Plan Mode", "planMode"],
    ["Always Ask", "alwaysAsk"],
    ["Accept File Edits", "acceptEdits"],
    ["Auto mode", "auto"],
    ["Bypass", "bypass"],
    ["Default Permissions", "defaultPermissions"],
    ["Auto-review", "autoReview"],
    ["Full Access", "fullAccess"],
    ["Plan", "plan"],
    ["Allow All", "allowAll"],
    ["Build", "build"],
    ["Write Approval", "writeApproval"],
    ["Default", "default"],
  ])("translates the provider's %s mode", (label, key) => {
    expect(scheduleModeLabel({ id: "mode", label }, t)).toBe(`«schedules.modeLabels.${key}»`);
  });

  it("uses the same AIT approval labels as the composer", async () => {
    await i18n.changeLanguage("zh-CN");
    expect(scheduleModeLabel({ id: "review", label: "Review edits and commands" }, t)).toBe(
      "逐次审批",
    );
    expect(scheduleModeLabel({ id: "read-only", label: "Read only" }, t)).toBe("只读");
  });

  it("recognises a mode by id when it has no label", () => {
    expect(scheduleModeLabel({ id: "Plan", label: null }, t)).toBe("«schedules.modeLabels.plan»");
  });

  it("keeps an unknown provider mode as the provider named it", () => {
    expect(scheduleModeLabel({ id: "yolo", label: "YOLO mode" }, t)).toBe("YOLO mode");
    expect(scheduleModeLabel({ id: "custom-mode" }, t)).toBe("custom-mode");
  });
});

describe("scheduleThinkingLabel", () => {
  it.each([
    ["none", "None"],
    ["minimal", "Minimal"],
    ["low", "Low"],
    ["medium", "Medium"],
    ["high", "High"],
    ["extra_high", "Extra high"],
    ["xhigh", "Extra high"],
    ["max", "Max"],
    ["off", "Off"],
    ["on", "On"],
  ])("words the %s effort the way the schedule form does", (id, label) => {
    expect(scheduleThinkingLabel({ id }, i18n.t)).toBe(label);
  });

  it("matches a provider label regardless of its casing", () => {
    expect(scheduleThinkingLabel({ id: "x", label: "EXTRA-HIGH" }, i18n.t)).toBe("Extra high");
  });

  it("keeps an effort the schedule form has no wording for", () => {
    expect(scheduleThinkingLabel({ id: "ultra_think" }, i18n.t)).toBe("Ultra think");
  });

  it("uses the active language's wording", async () => {
    await i18n.changeLanguage("fr");
    expect(scheduleThinkingLabel({ id: "medium" }, i18n.t)).toBe("Moyen");
  });
});
