import { afterEach, describe, expect, it } from "vitest";
import { getAgentProviderDefinition, getUnattendedModeId } from "@ait/protocol/provider-manifest";
import { i18n } from "@/i18n/i18next";
import { aitModeDescription } from "./ait-labels";
import { formatAgentFeatureLabel, formatAgentModeLabel, formatThinkingOptionLabel } from "./labels";

afterEach(async () => {
  await i18n.changeLanguage("en");
});

describe("formatAgentModeLabel", () => {
  it("explains the AIT file and Bash permissions in the mode picker", async () => {
    const provider = getAgentProviderDefinition("ait-agent");
    expect(provider.defaultModeId).toBe("review");
    expect(getUnattendedModeId(provider.id)).toBe("yolo");
    expect(provider.modes.find((mode) => mode.id === "yolo")?.colorTier).toBe("dangerous");
    await i18n.changeLanguage("zh-CN");
    expect(provider.modes.map((mode) => formatAgentModeLabel(mode))).toEqual([
      "逐次审批",
      "只读",
      "规划模式",
      "自动批准文件编辑",
      "YOLO（跳过权限确认）",
    ]);
    expect(provider.modes.slice(2).map((mode) => aitModeDescription(mode, i18n.t))).toEqual([
      "阅读项目并提出实施计划，不修改文件，也不运行命令。",
      "自动创建和编辑项目文件，每条 Bash 命令仍需你批准。",
      "命令以主机用户权限运行，可访问项目外文件和网络。",
    ]);
  });

  it("translates AIT permission modes and their descriptions without changing custom wording", async () => {
    const review = {
      id: "review",
      label: "Review edits and commands",
      description: "Approve each file change and Bash command on the host.",
    };
    const read = {
      id: "read-only",
      label: "Read only",
      description: "List, find, read and search project files without running commands.",
    };
    await i18n.changeLanguage("zh-CN");
    expect(formatAgentModeLabel(review)).toBe("逐次审批");
    expect(formatAgentModeLabel(read)).toBe("只读");
    expect(aitModeDescription(review, i18n.t)).toContain("每次修改文件");
    expect(aitModeDescription(read, i18n.t)).toContain("不能修改文件或运行命令");
    expect(formatAgentModeLabel({ ...review, label: "Custom review" })).toBe("Custom review");
    expect(aitModeDescription({ ...read, description: "Custom limits" }, i18n.t)).toBe(
      "Custom limits",
    );
    await i18n.changeLanguage("en");
    expect(formatAgentModeLabel(review)).toBe(review.label);
    expect(aitModeDescription(read, i18n.t)).toBe(read.description);
  });

  it("sentence-cases provider mode labels", () => {
    expect(formatAgentModeLabel({ id: "plan", label: "Plan" })).toBe("Plan");
    expect(formatAgentModeLabel({ id: "full-access", label: "Full Access" })).toBe("Full access");
    expect(formatAgentModeLabel({ id: "auto-review", label: "Auto-review" })).toBe("Auto-review");
    expect(formatAgentModeLabel({ id: "read_only", label: "read_only" })).toBe("Read only");
    expect(formatAgentModeLabel({ id: "acceptEdits", label: "acceptEdits" })).toBe("Accept edits");
  });

  it("splits compact mode ids when no provider label is available", () => {
    expect(formatAgentModeLabel({ id: "auto-review" })).toBe("Auto review");
  });
});

describe("localized OMP controls", () => {
  it("translates Chinese mode, effort and feature labels while keeping protocol ids intact", async () => {
    await i18n.changeLanguage("zh-CN");
    expect(formatAgentModeLabel({ id: "full", label: "Full Access" })).toBe("完全访问");
    expect(formatAgentModeLabel({ id: "write", label: "Allow File Writes" })).toBe("允许写入文件");
    expect(formatAgentModeLabel({ id: "ask", label: "Always Ask" })).toBe("始终询问");
    expect(formatAgentModeLabel({ id: "ask-cached", label: "Ask and Remember" })).toBe(
      "询问并记住",
    );
    expect(formatThinkingOptionLabel({ id: "default", label: "Default" })).toBe("默认");
    expect(formatThinkingOptionLabel({ id: "off", label: "off" })).toBe("关闭");
    expect(formatThinkingOptionLabel({ id: "max", label: "max" })).toBe("最高");
    expect(formatThinkingOptionLabel({ id: "xhigh", label: "xhigh" })).toBe("极高");
    for (const [id, label] of [
      ["autoCompaction", "自动压缩上下文"],
      ["autoRetry", "自动重试"],
      ["fastMode", "快速服务档位"],
      ["slowMode", "慢速服务档位"],
      ["thinking_mode", "思考"],
    ]) {
      expect(formatAgentFeatureLabel({ id, label: "Native English label" })).toBe(label);
    }
  });

  it.each(["ar", "es", "fr", "ja", "ko", "pt-BR", "ru", "zh-CN"])(
    "localizes standard OMP labels in %s",
    async (language) => {
      await i18n.changeLanguage(language);
      expect(formatThinkingOptionLabel({ id: "max" })).toBe(i18n.t("schedules.thinking.max"));
      expect(formatAgentFeatureLabel({ id: "autoRetry", label: "Automatic retry" })).not.toBe(
        "Automatic retry",
      );
      expect(formatAgentModeLabel({ id: "write", label: "Allow File Writes" })).not.toBe(
        "Allow file writes",
      );
    },
  );

  it("retains custom provider labels and follows language changes", async () => {
    const feature = { id: "autoRetry", label: "Automatic retry" };
    expect(formatAgentFeatureLabel(feature)).toBe("Automatic retry");
    await i18n.changeLanguage("zh-CN");
    expect(formatAgentFeatureLabel(feature)).toBe("自动重试");
    expect(feature.label).toBe("Automatic retry");
    expect(formatAgentFeatureLabel({ id: "custom", label: "My custom control" })).toBe(
      "My custom control",
    );
    expect(formatAgentModeLabel({ id: "full", label: "Custom mode" })).toBe("Custom mode");
    expect(formatThinkingOptionLabel({ id: "max", label: "Custom effort" })).toBe("Custom effort");
  });
});

describe("formatThinkingOptionLabel", () => {
  it("formats compact thinking option labels for display", () => {
    expect(formatThinkingOptionLabel({ id: "none", label: "none" })).toBe("None");
    expect(formatThinkingOptionLabel({ id: "low", label: "low" })).toBe("Low");
    expect(formatThinkingOptionLabel({ id: "medium", label: "medium" })).toBe("Medium");
    expect(formatThinkingOptionLabel({ id: "high", label: "high" })).toBe("High");
    expect(formatThinkingOptionLabel({ id: "xhigh", label: "xhigh" })).toBe("Extra high");
  });

  it("sentence-cases split provider labels", () => {
    expect(formatThinkingOptionLabel({ id: "extra_high", label: "extra_high" })).toBe("Extra high");
    expect(formatThinkingOptionLabel({ id: "think-hard", label: "think-hard" })).toBe("Think hard");
    expect(formatThinkingOptionLabel({ id: "xhigh", label: "XHigh" })).toBe("Extra high");
  });
});
