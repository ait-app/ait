import { loadHostShares } from "@/sharing/share-lists";
import { VisitorName } from "./visitor-name";
import { SettingsSection, SettingsCard, SettingsRow } from "@/components/settings";
import { settingsStyles } from "@/styles/settings";
import { StatusBadge } from "@/components/ui/status-badge";
import { Button } from "@/components/ui/button";
import type { SeenDevice } from "@/sharing/share-devices";
import { visitorName, duplicateNames } from "@/sharing/author";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AccessRule, RecentDenial, ShareGroup, ShareSetting } from "@ait/protocol/messages";
import { router } from "expo-router";
import { View, Text, Pressable } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Check, Ban, Trash2, ArrowUpRight } from "lucide-react-native";
import { PermissionBadge, ShareField, SharePrimaryButton } from "./share-ui";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useHostRuntimeClient } from "@/runtime/host-runtime";

const subjects = ["everyone", "group", "user", "device", "kind"] as const;
const operations = ["read", "write", "terminal", "files", "download", "approve"] as const;
const times = ["always", "night", "weekend"] as const;
const kinds = ["web", "desktop", "mobile"] as const;
const UUID_PATTERN = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
type Target = (typeof subjects)[number];
type Kind = (typeof kinds)[number];
type Data = {
  rules: AccessRule[];
  recentDenials: RecentDenial[];
  groups: ShareGroup[];
  shares: ShareSetting[];
  devices: SeenDevice[];
};

function buildSubject(target: Target, id: string, kind: Kind): AccessRule["subject"] | null {
  if (target === "everyone") return "everyone";
  if (target === "kind") return { kind };
  const trimmed = id.trim();
  if (!UUID_PATTERN.test(trimmed)) return null;
  if (target === "group") return { group: trimmed };
  if (target === "user") return { user: trimmed };
  return { device: trimmed };
}

export function AccessRules({ serverId }: { serverId: string }) {
  const { theme } = useUnistyles();
  const { t, i18n } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<Target>("everyone");
  const [id, setId] = useState("");
  const [kind, setKind] = useState<Kind>("web");
  const [operation, setOperation] = useState<AccessRule["operation"]>("write");
  const [scope, setScope] = useState("");
  const [when, setWhen] = useState<AccessRule["when"]>("night");
  const [requestedEffect, setEffect] = useState<"deny" | "allow">("deny");
  useEffect(() => {
    let active = true;
    setError(null);
    setData(null);
    if (!client) return;
    void Promise.all([client.listAccessRules(), loadHostShares(serverId, client)])
      .then(([{ rules, recentDenials = [] }, { groups, shares, recentDevices = [] }]) => {
        if (active)
          setData({
            rules,
            recentDenials,
            groups,
            devices: recentDevices,
            shares: shares.filter((s) => s.state === "accepted" && s.shareId),
          });
      })
      .catch(() => {
        if (active) setError(t("sharing.loadError"));
      });
    return () => {
      active = false;
    };
  }, [client, serverId, t]);
  async function save(rules: AccessRule[]) {
    if (!client || busy || !data) return;
    setBusy(true);
    setError(null);
    try {
      const result = await client.setAccessRules(rules);
      setData({ ...data, rules: result.rules, recentDenials: result.recentDenials ?? [] });
    } catch {
      setError(t("sharing.updateError"));
    } finally {
      setBusy(false);
    }
  }
  const name = (key: string) =>
    t(`sharing.${key === "read" ? "view" : key === "write" ? "change" : key}`);
  function options<T extends string>(values: readonly T[]) {
    return values.map((value) => ({ value, label: name(value) }));
  }
  const groups = data?.groups.map((g) => ({ value: g.groupId, label: g.name })) ?? [];
  const scopes = [
    { value: "", label: name("all") },
    ...(data?.shares ?? []).map((s) => ({
      value: s.shareId ?? "",
      label: [
        s.displayName || s.projectName || name("scope." + s.resourceKind),
        groups.find((g) => g.value === s.groupId)?.label ?? name(s.groupId ? "group" : "direct"),
      ].join(" · "),
    })),
  ];
  const english = i18n.resolvedLanguage === "en";
  function actionLabel(method: string) {
    if (method === "agent.message.send.request") return name("sendMessage");
    if (method === "share.task.submit.request") return name("blockedSubmit");
    if (method === "agent.permission.resolve.request") return name("blockedApprove");
    if (method === "terminal.input" || method === "terminal.input.request")
      return name("typeTerminal");
    if (method.startsWith("terminal.")) return name("blockedTerminal");
    if (method === "fs.file.download_token.request" || method === "agent.timeline.export.request")
      return name("blockedDownload");
    if (method.includes("upload")) return name("uploadFile");
    if (method === "fs.file.write.request" || method.startsWith("fs.entry."))
      return name("blockedFiles");
    return name("accessResource");
  }
  const subject = buildSubject(target, id, kind);
  const visitors =
    data?.devices.filter((device) =>
      data.rules.some(
        ({ subject }) =>
          typeof subject === "object" && "user" in subject && subject.user === device.userId,
      ),
    ) ?? [];
  const duplicates = duplicateNames([...visitors, ...(data?.recentDenials ?? [])]);
  function describe(who: AccessRule["subject"]) {
    if (who === "everyone") return name(who);
    if ("group" in who) return groups.find((g) => g.value === who.group)?.label ?? name("group");
    if ("kind" in who) return name("clientSubjects." + who.kind);
    if ("device" in who)
      return (
        data?.devices.find((d) => d.deviceId === who.device)?.deviceName || name("unnamedDevice")
      );
    const guest =
      data?.devices.find((d) => d.userId === who.user) ??
      data?.recentDenials.find((d) => d.userId === who.user);
    return guest ? visitorName(guest, duplicates, t) : name("guest");
  }
  function shareLabel(share?: ShareSetting) {
    return (
      share?.displayName ||
      share?.projectName ||
      (share ? name("scope." + share.resourceKind) : name("title"))
    );
  }
  function denialContext(denial: RecentDenial) {
    const share = data?.shares.find((s) => s.shareId === denial.shareId);
    return share
      ? shareLabel(share) +
          " · " +
          t(
            `sharing.permission.${typeof share.permission === "string" ? share.permission : "custom"}`,
          )
      : name("title");
  }
  const customScope = typeof data?.shares.find((s) => s.shareId === scope)?.permission === "object";
  const effect = customScope ? "deny" : requestedEffect;
  const selectedScope = scopes.find((s) => s.value === scope);
  function ruleSentence(
    who: AccessRule["subject"] | null,
    action: AccessRule["operation"],
    shareId?: string | null,
  ) {
    const plural = who === "everyone" || (who && "kind" in who);
    return t(shareId ? "sharing.ruleSummary" : "sharing.ruleAll", {
      who: who ? describe(who) : name(target),
      where: shareLabel(data?.shares.find((s) => s.shareId === shareId)),
      action: name("ruleActions." + action + (plural ? "" : "_single")),
    });
  }
  const preview = english
    ? [
        ruleSentence(subject, operation, scope),
        when !== "always" && name(when).toLocaleLowerCase("en"),
      ]
        .filter(Boolean)
        .join(", ")
    : [
        subject ? describe(subject) : name(target),
        scope ? shareLabel(data?.shares.find((s) => s.shareId === scope)) : null,
        when !== "always" && name(when),
        name(operation),
      ]
        .filter(Boolean)
        .join(" ");
  const addDisabled = !subject || busy || !selectedScope || !data || data.rules.length >= 64;
  const showIdFormatError =
    (target === "device" || target === "user") && id.trim().length > 0 && !subject;
  function remove(index: number) {
    if (data) void save(data.rules.filter((_, i) => i !== index));
  }
  function add() {
    if (!data || !subject || !selectedScope || data.rules.length >= 64) return;
    void save([
      ...data.rules,
      { subject, operation, shareId: scope || null, when, allow: effect === "allow" },
    ]);
  }
  return (
    <>
      <SettingsSection title={name("rules")} description={name("ruleIntro")}>
        {error || !client ? (
          <Text accessibilityRole="alert" style={settingsStyles.rowError}>
            {error ?? name("hostUnavailable")}
          </Text>
        ) : null}
        {!data && client && !error && (
          <LoadingSpinner size="small" color={theme.colors.foregroundMuted} />
        )}
      </SettingsSection>
      {data && (
        <>
          <SettingsSection
            title={name("sharingDefaults")}
            trailing={
              <Pressable
                accessibilityRole="link"
                style={settingsStyles.sectionHeaderLink}
                hitSlop={6}
                onPress={() => router.push("/shared")}
              >
                <Text style={settingsStyles.sectionHeaderLinkText}>{name("editShares")}</Text>
                <ArrowUpRight size={13} color={theme.colors.foregroundMuted} />
              </Pressable>
            }
          >
            <SettingsCard>
              {data.shares.map((s) => (
                <SettingsRow
                  key={s.settingId}
                  label={s.displayName || s.projectName || name("scope." + s.resourceKind)}
                  hint={[
                    name("scope." + s.resourceKind),
                    groups.find((g) => g.value === s.groupId)?.label ??
                      name(s.groupId ? "group" : "direct"),
                  ].join(" · ")}
                >
                  <PermissionBadge permission={s.permission} />
                </SettingsRow>
              ))}
            </SettingsCard>
            <Text style={settingsStyles.rowHint}>
              {data.shares.length ? name("noShare") : name("emptyOutgoingHint")}
            </Text>
          </SettingsSection>
          <SettingsSection title={name("ruleBuilder")}>
            <View style={[settingsStyles.panel, styles.builder]}>
              <View style={styles.fields}>
                <ShareField<Target>
                  label={name("who")}
                  value={target}
                  options={options(subjects)}
                  onChange={(next) => {
                    setTarget(next);
                    setId(next === "group" ? (groups[0]?.value ?? "") : "");
                  }}
                />
                {target === "group" ? (
                  <ShareField<string>
                    label={name("group")}
                    value={id}
                    options={groups}
                    onChange={setId}
                  />
                ) : target === "kind" ? (
                  <ShareField<Kind>
                    label={name("kind")}
                    value={kind}
                    options={options(kinds)}
                    onChange={setKind}
                  />
                ) : null}
                <ShareField<AccessRule["operation"]>
                  label={name("operation")}
                  value={operation}
                  options={options(operations)}
                  onChange={setOperation}
                />
                <ShareField<string>
                  label={name("where")}
                  value={scope}
                  options={scopes}
                  onChange={setScope}
                />
                <ShareField<AccessRule["when"]>
                  wide
                  label={name("when")}
                  value={when}
                  options={options(times)}
                  onChange={setWhen}
                />
                <ShareField<"deny" | "allow">
                  label={name("effect")}
                  value={effect}
                  disabled={customScope}
                  leading={
                    effect === "allow" ? (
                      <Check size={13} color={theme.colors.statusSuccess} />
                    ) : (
                      <Ban size={13} color={theme.colors.statusDanger} />
                    )
                  }
                  options={options(["deny", "allow"] as const)}
                  onChange={setEffect}
                />
              </View>
              {(target === "device" || target === "user") && (
                <Field
                  label={name(target)}
                  error={showIdFormatError ? "UUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)" : null}
                >
                  <FormTextInput
                    key={target}
                    size="sm"
                    accessibilityLabel={name(target)}
                    initialValue={id}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder={name(target) + " UUID"}
                    onChangeText={setId}
                  />
                </Field>
              )}
              <View style={styles.previewBar}>
                <View style={settingsStyles.rowContent}>
                  <Text style={settingsStyles.rowHint}>
                    {name("preview")}
                    <Text style={styles.preview}>
                      {preview} →{" "}
                      <Text style={effect === "allow" ? styles.allow : styles.deny}>
                        {name(effect)}
                      </Text>
                    </Text>
                  </Text>
                </View>
                <SharePrimaryButton onPress={add} disabled={addDisabled}>
                  {name("add")}
                </SharePrimaryButton>
              </View>
              <Text style={settingsStyles.rowHint}>{name("priority")}</Text>
              {(customScope ||
                (!scope && data.shares.some((s) => typeof s.permission === "object"))) && (
                <Text style={settingsStyles.rowHint}>{name("customLimit")}</Text>
              )}
            </View>

            <SettingsCard>
              {data.rules.map((rule, i) => {
                const Icon = rule.allow ? Check : Ban;
                const share = data.shares.find((s) => s.shareId === rule.shareId);
                const label = ruleSentence(rule.subject, rule.operation, rule.shareId);
                const guestId =
                  rule.subject !== "everyone" && "user" in rule.subject
                    ? rule.subject.user
                    : undefined;
                const relation = !rule.allow
                  ? "tighten"
                  : typeof share?.permission === "object"
                    ? "customLimit"
                    : share?.permission === "viewer" && rule.operation === "write"
                      ? "relaxRead"
                      : "relax";
                const hint = [name(relation), rule.when !== "always" && name(rule.when)]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <View style={styles.rule} key={JSON.stringify([rule, i])}>
                    <Icon
                      size={16}
                      color={rule.allow ? theme.colors.statusSuccess : theme.colors.statusDanger}
                    />
                    <View style={styles.fill}>
                      <VisitorName userId={guestId} name={guestId ? describe(rule.subject) : label}>
                        <SettingsRow label={label} hint={hint}>
                          <View style={styles.actions}>
                            <StatusBadge
                              variant={rule.allow ? "success" : "error"}
                              label={name(rule.allow ? "allow" : "deny")}
                            />
                            <Button
                              leftIcon={Trash2}
                              size="xs"
                              variant="ghost"
                              accessibilityLabel={name("remove") + " · " + label}
                              disabled={busy}
                              onPress={() => remove(i)}
                            />
                          </View>
                        </SettingsRow>
                      </VisitorName>
                    </View>
                  </View>
                );
              })}
            </SettingsCard>
            <Text style={settingsStyles.rowHint}>{name("ruleLimits")}</Text>
          </SettingsSection>
          {data.recentDenials.length > 0 && (
            <SettingsSection title={name("recentDenials")}>
              <SettingsCard>
                {data.recentDenials.map((denial, i) => (
                  <VisitorName
                    key={i}
                    userId={denial.userId}
                    name={visitorName(denial, duplicates, t)}
                  >
                    <SettingsRow
                      label={
                        new Date(denial.at).toLocaleTimeString(i18n.resolvedLanguage, {
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: false,
                        }) +
                        "　" +
                        visitorName(denial, duplicates, t) +
                        " · " +
                        (denial.deviceName || name("unnamedDevice")) +
                        " " +
                        actionLabel(denial.method)
                      }
                      hint={denialContext(denial)}
                    />
                  </VisitorName>
                ))}
              </SettingsCard>
            </SettingsSection>
          )}
        </>
      )}
    </>
  );
}
const styles = StyleSheet.create((theme) => ({
  builder: { padding: theme.spacing[3], gap: theme.spacing[3] },
  fields: { flexDirection: "row", flexWrap: "wrap", columnGap: 6, rowGap: theme.spacing[2] },
  previewBar: {
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    paddingTop: theme.spacing[2],
  },
  preview: { color: theme.colors.foreground },
  allow: { color: theme.colors.statusSuccess },
  deny: { color: theme.colors.statusDanger },
  rule: { flexDirection: "row", alignItems: "center", paddingStart: theme.spacing[3] },
  fill: { flex: 1, minWidth: 0 },
  actions: { flexDirection: "row", gap: theme.spacing[2], alignItems: "center" },
}));
