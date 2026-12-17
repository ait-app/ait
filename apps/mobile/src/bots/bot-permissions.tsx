import React, { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useUnistyles } from "react-native-unistyles";
import type { AgentMode, ProviderSnapshotEntry } from "@ait/protocol/agent-types";
import type { BotManageScope, BotPermissions, BotToolGroup } from "@ait/protocol/bot/types";
import {
  getModeVisuals,
  getUnattendedModeId,
  type AgentModeColorTier,
  type AgentProviderDefinition,
} from "@ait/protocol/provider-manifest";
import { aitModeDescription } from "@/agent-controls/ait-labels";
import { getAgentModeIcon } from "@/agent-controls/icons";
import { formatAgentModeLabel } from "@/agent-controls/labels";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { DropdownTrigger } from "@/components/ui/dropdown-trigger";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { buildProviderDefinitions } from "@/utils/provider-definitions";
import {
  applyBotPermissionLevel,
  BOT_PRESET_LEVELS,
  botPermissionLevel,
  type BotPermissionLevel,
  type BotPermissionSupport,
} from "./permissions";
import { BotAgentConfigs, type AgentHost } from "./bot-agent-configs";
import { botPermissionStyles as styles } from "./styles";

type GrantableGroup = Exclude<BotToolGroup, "observe" | "workspaces">;

const GROUP_LABEL_KEYS: Record<GrantableGroup, string> = {
  agents: "bots.groupAgents",
  create_agents: "bots.groupCreateAgents",
  manage_agents: "bots.groupManageAgents",
  create_workspaces: "bots.groupCreateWorkspaces",
  stop: "bots.groupStop",
  schedules: "bots.groupSchedules",
  scripts: "bots.groupScripts",
  terminals: "bots.groupTerminals",
};

const AGENT_GROUPS: readonly GrantableGroup[] = ["create_agents", "manage_agents", "stop"];
const AUTOMATION_GROUPS: readonly GrantableGroup[] = [
  "create_workspaces",
  "schedules",
  "scripts",
  "terminals",
];
/** COMPAT(botPermissionGroups): hosts with the single Agents switch and no Workspace creation. */
const LEGACY_AGENT_GROUPS: readonly GrantableGroup[] = ["agents", "stop"];
const LEGACY_AUTOMATION_GROUPS: readonly GrantableGroup[] = ["schedules", "scripts", "terminals"];

/** Groups whose tools run commands on this machine. */
const RISKY_GROUPS: ReadonlySet<GrantableGroup> = new Set(["scripts", "terminals"]);
/** Groups that reach Agents the user started, not only the Bot's own. */
const REACHING_GROUPS: ReadonlySet<GrantableGroup> = new Set(["agents", "manage_agents"]);

/** Menu value for a provider the Bot may not start Agents with. */
const NOT_ALLOWED = "";

/** One provider's mode choices. */
interface ProviderModeChoices {
  provider: string;
  label: string;
  available: boolean;
  modes: readonly AgentMode[];
}

/**
 * Mode choices for each provider in the snapshot, followed by configured providers that are no
 * longer available, so they stay visible and can be cleared.
 */
function modeChoices(
  providers: ProviderSnapshotEntry[],
  modes: BotPermissions["modes"],
): ProviderModeChoices[] {
  const available = new Set(providers.map((entry) => entry.provider));
  return [
    ...providers.map((entry) => ({
      provider: entry.provider,
      label: entry.label || entry.provider,
      available: true,
      modes: entry.modes ?? [],
    })),
    ...Object.entries(modes)
      .filter(([provider]) => !available.has(provider))
      .map(([provider, ids]) => ({
        provider,
        label: provider,
        available: false,
        modes: ids.slice(0, 1).map((id) => ({ id, label: id })),
      })),
  ];
}

function tierColor(
  tier: AgentModeColorTier | undefined,
  colors: ReturnType<typeof useUnistyles>["theme"]["colors"],
): string {
  if (tier === "safe") return colors.statusSuccess;
  if (tier === "moderate") return colors.statusWarning;
  if (tier === "dangerous") return colors.statusDanger;
  return colors.foregroundMuted;
}

/** Whether a mode lets Agents act without approval: the provider's unattended or a dangerous mode. */
function isUnattendedMode(
  provider: string,
  modeId: string | undefined,
  definitions: AgentProviderDefinition[],
): boolean {
  if (!modeId) return false;
  return (
    modeId === getUnattendedModeId(provider) ||
    getModeVisuals(provider, modeId, definitions)?.colorTier === "dangerous"
  );
}

/** The mode a provider's Agents get, picked from the same labels and icons as the composer. */
function ProviderModeRow({
  choices,
  selected,
  definitions,
  disabled,
  onChange,
}: {
  choices: ProviderModeChoices;
  selected: string | undefined;
  definitions: AgentProviderDefinition[];
  disabled: boolean;
  onChange: (mode: string) => void;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const { provider } = choices;
  // A saved mode the provider stopped listing stays selectable, so nothing clears it by accident.
  const modes =
    selected && !choices.modes.some((mode) => mode.id === selected)
      ? [...choices.modes, { id: selected, label: selected }]
      : choices.modes;
  // Only modes the provider lists get its labels; a retired or unavailable one shows its id.
  const label = (mode: AgentMode) =>
    choices.available && choices.modes.includes(mode) ? formatAgentModeLabel(mode, t) : mode.id;
  const current = modes.find((mode) => mode.id === selected);
  const CurrentIcon = getAgentModeIcon(provider, selected ?? "", definitions);
  const currentTier = selected
    ? getModeVisuals(provider, selected, definitions)?.colorTier
    : undefined;
  const unattended = isUnattendedMode(provider, selected, definitions);
  const hint = !choices.available ? (
    t("bots.providerUnavailableHint")
  ) : unattended ? (
    <Text style={styles.warning} testID={`bot-mode-${provider}-warning`}>
      {t("bots.unattendedModeHint")}
    </Text>
  ) : undefined;
  return (
    <SettingsRow label={choices.label} hint={hint} testID={`bot-mode-row-${provider}`}>
      <DropdownMenu>
        <DropdownTrigger
          accessibilityRole="button"
          accessibilityLabel={t("bots.agentModeFor", { provider: choices.label })}
          disabled={disabled}
          testID={`bot-mode-${provider}`}
        >
          <View style={styles.modeValue}>
            {current ? (
              <CurrentIcon size={14} color={tierColor(currentTier, theme.colors)} />
            ) : null}
            <Text style={current ? styles.value : styles.mutedValue}>
              {current ? label(current) : t("bots.modeNotAllowed")}
            </Text>
          </View>
        </DropdownTrigger>
        <DropdownMenuContent side="bottom" align="end" width={260}>
          <DropdownMenuItem
            selected={!current}
            onSelect={() => onChange(NOT_ALLOWED)}
            testID={`bot-mode-${provider}-option-none`}
          >
            {t("bots.modeNotAllowed")}
          </DropdownMenuItem>
          {modes.length ? <DropdownMenuSeparator /> : null}
          {modes.map((mode) => {
            const Icon = getAgentModeIcon(provider, mode.id, definitions);
            const tier = getModeVisuals(provider, mode.id, definitions)?.colorTier;
            return (
              <DropdownMenuItem
                key={mode.id}
                selected={mode.id === selected}
                leading={<Icon size={16} color={tierColor(tier, theme.colors)} />}
                description={provider === "ait-agent" ? aitModeDescription(mode, t) : undefined}
                onSelect={() => onChange(mode.id)}
                testID={`bot-mode-${provider}-option-${mode.id}`}
              >
                {label(mode)}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </SettingsRow>
  );
}

function GroupRow({
  group,
  checked,
  disabled,
  onChange,
}: {
  group: GrantableGroup;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  const label = t(GROUP_LABEL_KEYS[group]);
  const risky = RISKY_GROUPS.has(group);
  // Spell out a group's reach only once it is on, next to the switch that grants it.
  const warningKey = !checked
    ? null
    : risky
      ? "bots.commandRiskHint"
      : REACHING_GROUPS.has(group)
        ? "bots.commandReachHint"
        : null;
  return (
    <SettingsRow
      label={label}
      hint={
        warningKey ? (
          <Text style={styles.warning} testID={`bot-group-${group}-warning`}>
            {t(warningKey)}
          </Text>
        ) : undefined
      }
      testID={`bot-group-row-${group}`}
    >
      <View style={styles.control}>
        {risky ? (
          <Text style={styles.riskBadge} testID={`bot-group-${group}-risk`}>
            {t("bots.highRisk")}
          </Text>
        ) : null}
        <Switch
          value={checked}
          onValueChange={onChange}
          disabled={disabled}
          accessibilityLabel={label}
          testID={`bot-group-${group}`}
        />
      </View>
    </SettingsRow>
  );
}

type ManageChoice = "off" | BotManageScope;

const MANAGE_CHOICES: readonly ManageChoice[] = ["off", "bot", "all"];

/** Whether and which Agents the Bot may prompt and reconfigure, on hosts with `manageScope`. */
function ManageRow({
  value,
  disabled,
  onChange,
}: {
  value: ManageChoice;
  disabled: boolean;
  onChange: (value: ManageChoice) => void;
}) {
  const { t } = useTranslation();
  const label = t(GROUP_LABEL_KEYS.manage_agents);
  return (
    <SettingsRow
      label={label}
      hint={
        value === "all" ? (
          <Text style={styles.warning} testID="bot-group-manage_agents-warning">
            {t("bots.commandReachHint")}
          </Text>
        ) : undefined
      }
      testID="bot-group-row-manage_agents"
    >
      <DropdownMenu>
        <DropdownTrigger
          accessibilityRole="button"
          accessibilityLabel={label}
          disabled={disabled}
          testID="bot-group-manage_agents"
        >
          <Text style={value === "off" ? styles.mutedValue : styles.value}>
            {t(`bots.manageScope.${value}`)}
          </Text>
        </DropdownTrigger>
        <DropdownMenuContent side="bottom" align="end" width={240}>
          {MANAGE_CHOICES.map((choice) => (
            <DropdownMenuItem
              key={choice}
              selected={choice === value}
              onSelect={() => onChange(choice)}
              testID={`bot-group-manage_agents-option-${choice}`}
            >
              {t(`bots.manageScope.${choice}`)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </SettingsRow>
  );
}

/**
 * Bot permissions shared by setup and settings: a preset level on top, the tool-group switches
 * below it, and the list of allowed Agent configurations. `collapsed` (setup) shows the switches only
 * for the custom level. Hosts without separate agent groups (`legacyGroups`) get the single
 * Agents switch and no Workspace creation; hosts with `manageScope` choose which Agents the Bot
 * manages instead of switching management on.
 */
export function BotPermissionFields({
  providers,
  value,
  onChange,
  disabled,
  agentHost,
  onEditingAgent,
  legacyGroups = false,
  manageScope = false,
  collapsed = false,
}: {
  providers: ProviderSnapshotEntry[];
  value: BotPermissions;
  onChange: (value: BotPermissions) => void;
  disabled: boolean;
  agentHost?: AgentHost;
  onEditingAgent?: (editing: boolean) => void;
  legacyGroups?: boolean;
  /** COMPAT(botManageScope): the host accepts `manageScope`. */
  manageScope?: boolean;
  collapsed?: boolean;
}) {
  const { t } = useTranslation();
  const [customPicked, setCustomPicked] = useState(false);
  const definitions = useMemo(() => buildProviderDefinitions(providers), [providers]);
  const support: BotPermissionSupport = { legacyGroups, manageScope: manageScope && !legacyGroups };
  const derived = botPermissionLevel(value, support);
  const level: BotPermissionLevel = customPicked ? "custom" : derived;
  const granted = (group: GrantableGroup) =>
    value.groups.includes(group) ||
    (!legacyGroups &&
      (group === "create_agents" || group === "manage_agents") &&
      value.groups.includes("agents"));
  const setGroup = (group: GrantableGroup, on: boolean) => {
    // Saving a profile the client edited drops the retired `agents` in favour of what it shows.
    const current = value.groups.flatMap((id): BotToolGroup[] =>
      id === "agents" && !legacyGroups ? ["create_agents", "manage_agents"] : [id],
    );
    const groups = on ? [...new Set([...current, group])] : current.filter((id) => id !== group);
    setCustomPicked(false);
    onChange({ ...value, groups });
  };
  const setLevel = (next: BotPermissionLevel) => {
    if (next === "custom") {
      setCustomPicked(true);
      return;
    }
    setCustomPicked(false);
    onChange(applyBotPermissionLevel(value, next, support));
  };
  const setManage = (choice: ManageChoice) => {
    const groups = value.groups.flatMap((id): BotToolGroup[] =>
      id === "agents" ? ["create_agents", "manage_agents"] : [id],
    );
    const others = groups.filter((id) => id !== "manage_agents");
    setCustomPicked(false);
    onChange(
      choice === "off"
        ? { ...value, groups: others }
        : {
            ...value,
            groups: groups.includes("manage_agents") ? groups : [...others, "manage_agents"],
            manageScope: choice,
          },
    );
  };
  const manageChoice: ManageChoice = granted("manage_agents")
    ? (value.manageScope ?? "all")
    : "off";
  const setMode = (provider: string, mode: string) => {
    const next = { ...value.modes };
    if (mode === NOT_ALLOWED) delete next[provider];
    else next[provider] = [mode];
    onChange({ ...value, modes: next });
  };
  const levelOptions = [...BOT_PRESET_LEVELS, "custom" as const].map((id) => ({
    value: id,
    label: t(`bots.level.${id}`),
    disabled,
    testID: `bot-level-${id}`,
  }));
  const showGroups = !collapsed || level === "custom";
  const choices = agentHost
    ? []
    : modeChoices(providers, value.modes).filter(({ provider }) => value.modes[provider]?.length);
  return (
    <View style={styles.root} testID="bot-permissions">
      <SettingsSection title={t("bots.levelTitle")} flush>
        <SegmentedControl
          size="sm"
          options={levelOptions}
          value={level}
          onValueChange={(next) => {
            if (!disabled) setLevel(next);
          }}
          testID="bot-level"
        />
        <Text style={styles.summary} testID="bot-level-summary">
          {t(`bots.levelSummary.${level}`)}
        </Text>
      </SettingsSection>
      {showGroups ? (
        <>
          <SettingsSection title={t("bots.sectionAgents")} flush>
            <SettingsCard>
              <SettingsRow label={t("bots.groupObserve")} testID="bot-group-observe">
                <Text style={styles.mutedValue}>{t("bots.alwaysAllowed")}</Text>
              </SettingsRow>
              {(legacyGroups ? LEGACY_AGENT_GROUPS : AGENT_GROUPS).map((group) =>
                group === "manage_agents" && support.manageScope ? (
                  <ManageRow
                    key={group}
                    value={manageChoice}
                    disabled={disabled}
                    onChange={setManage}
                  />
                ) : (
                  <GroupRow
                    key={group}
                    group={group}
                    checked={granted(group)}
                    disabled={disabled}
                    onChange={(on) => setGroup(group, on)}
                  />
                ),
              )}
            </SettingsCard>
          </SettingsSection>
          <SettingsSection
            title={t("bots.sectionAutomation")}
            info={t("bots.terminalsWarning")}
            flush
          >
            <SettingsCard>
              {(legacyGroups ? LEGACY_AUTOMATION_GROUPS : AUTOMATION_GROUPS).map((group) => (
                <GroupRow
                  key={group}
                  group={group}
                  checked={granted(group)}
                  disabled={disabled}
                  onChange={(on) => setGroup(group, on)}
                />
              ))}
            </SettingsCard>
          </SettingsSection>
        </>
      ) : null}
      <SettingsSection title={t("bots.modeCap")} info={t("bots.modeCapWarning")} flush>
        {agentHost ? (
          <BotAgentConfigs
            host={agentHost}
            providers={providers}
            value={value}
            onChange={(agentConfigs) => onChange({ ...value, modes: {}, agentConfigs })}
            onEditing={onEditingAgent}
            disabled={disabled}
            unattended={(provider, mode) => isUnattendedMode(provider, mode, definitions)}
          />
        ) : (
          <>
            <Text style={styles.summary}>{t("bots.agentUpgrade")}</Text>
            {choices.length ? (
              <SettingsCard testID="bot-modes">
                {choices.map((choice) => (
                  <ProviderModeRow
                    key={choice.provider}
                    choices={choice}
                    selected={value.modes[choice.provider]?.[0]}
                    definitions={definitions}
                    disabled={disabled}
                    onChange={(mode) => setMode(choice.provider, mode)}
                  />
                ))}
              </SettingsCard>
            ) : null}
          </>
        )}
      </SettingsSection>
    </View>
  );
}
