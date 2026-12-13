import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AccessRule, RecentDenial, ShareGroup, ShareSetting } from "@ait/protocol/messages";
import { router } from "expo-router";
import { View, Text, Pressable } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Check, Ban, Trash2, RefreshCw } from "lucide-react-native";
import { PermissionBadge, ShareField, SectionHeading, ui } from "./share-ui";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { useHostRuntimeClient } from "@/runtime/host-runtime";

const subjects = ["everyone", "group", "user", "device", "kind"] as const;
const operations = ["read", "write", "terminal", "files", "download", "approve"] as const;
const times = ["always", "night", "weekend"] as const;
const kinds = ["web", "desktop", "mobile"] as const;
type Target = (typeof subjects)[number];
type Kind = (typeof kinds)[number];
type Data = {
  rules: AccessRule[];
  recentDenials: RecentDenial[];
  groups: ShareGroup[];
  shares: ShareSetting[];
};

function buildSubject(target: Target, id: string, kind: Kind): AccessRule["subject"] | null {
  if (target === "everyone") return "everyone";
  if (target === "kind") return { kind };
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)) return null;
  if (target === "group") return { group: id };
  if (target === "user") return { user: id };
  return { device: id };
}

export function AccessRules({ serverId }: { serverId: string }) {
  const { theme } = useUnistyles();
  const { t, i18n } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const [data, setData] = useState<Data | null>(null);
  const [version, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<Target>("everyone");
  const [id, setId] = useState("");
  const [kind, setKind] = useState<Kind>("web");
  const [operation, setOperation] = useState<AccessRule["operation"]>("write");
  const [scope, setScope] = useState("");
  const [when, setWhen] = useState<AccessRule["when"]>("night");
  const [effect, setEffect] = useState<"deny" | "allow">("deny");
  useEffect(() => {
    let active = true;
    setError(null);
    setData(null);
    if (!client) return;
    void Promise.all([client.listAccessRules(), client.listShares()])
      .then(([{ rules, recentDenials = [] }, { groups, shares }]) => {
        if (active)
          setData({
            rules,
            recentDenials,
            groups,
            shares: shares.filter((s) => s.state === "accepted" && s.shareId),
          });
      })
      .catch(() => {
        if (active) setError(t("sharing.loadError"));
      });
    return () => {
      active = false;
    };
  }, [client, t, version]);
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
        s.displayName || s.resourceKey || name("scope.node"),
        groups.find((g) => g.value === s.groupId)?.label ?? s.groupId ?? t("sharing.direct"),
      ].join(" · "),
    })),
  ];
  function actionLabel(method: string) {
    if (method === "agent.permission.resolve.request") return name("approve");
    if (method === "fs.file.download_token.request" || method === "agent.timeline.export.request")
      return name("download");
    if (method.startsWith("terminal.")) return name("terminal");
    if (method === "agent.message.send.request" || method === "share.task.submit.request")
      return name("change");
    if (method === "fs.file.write.request" || method.startsWith("fs.entry.")) return name("files");
    return method;
  }
  const subject = buildSubject(target, id, kind);
  function describe(who: AccessRule["subject"]) {
    if (who === "everyone") return name(who);
    if ("group" in who) return groups.find((g) => g.value === who.group)?.label ?? who.group;
    if ("kind" in who) return name(who.kind);
    return "user" in who ? who.user : who.device;
  }
  const selectedScope = scopes.find((s) => s.value === scope);
  const preview = [
    subject ? describe(subject) : name(target),
    scope ? selectedScope?.label : null,
    name(when),
    name(operation),
  ]
    .filter(Boolean)
    .join(" ");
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
    <View>
      <View style={ui.inset}>
        <SectionHeading title={name("rules")}>
          <Pressable
            disabled={busy || !client}
            accessibilityRole="button"
            accessibilityLabel={name("refresh")}
            hitSlop={8}
            onPress={() => refresh((n) => n + 1)}
          >
            <RefreshCw size={14} color={theme.colors.foregroundMuted} />
          </Pressable>
        </SectionHeading>
        <Text style={ui.meta}>{name("ruleIntro")}</Text>
        {error || !client ? (
          <Text accessibilityRole="alert" style={ui.danger}>
            {error ?? name("hostUnavailable")}
          </Text>
        ) : null}
      </View>
      {data && (
        <>
          <View style={[ui.section, ui.inset]}>
            <SectionHeading title={name("sharingDefaults")}>
              <Pressable accessibilityRole="link" onPress={() => router.push("/shared")}>
                <Text style={[ui.meta, ui.positive]}>{name("editShares")}</Text>
              </Pressable>
            </SectionHeading>
          </View>
          {data.shares.map((s) => (
            <View key={s.settingId} style={ui.item}>
              <View style={ui.fill}>
                <Text style={ui.text}>{s.displayName || s.resourceKey || name("scope.node")}</Text>
                <Text style={ui.meta}>
                  {[
                    name(`scope.${s.resourceKind}`),
                    groups.find((g) => g.value === s.groupId)?.label ?? s.groupId ?? name("direct"),
                  ].join(" · ")}
                </Text>
              </View>
              <PermissionBadge permission={s.permission} />
            </View>
          ))}
          <Text style={[ui.meta, styles.note]}>
            {data.shares.length ? name("noShare") : name("emptyOutgoingHint")}
          </Text>
          <View style={[ui.section, ui.inset]}>
            <SectionHeading title={name("ruleBuilder")} />
          </View>
          <View style={[ui.panel, ui.group, styles.builder]}>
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
                label={name("when")}
                value={when}
                options={options(times)}
                onChange={setWhen}
              />
              <ShareField<"deny" | "allow">
                label={name("effect")}
                value={effect}
                options={options(["deny", "allow"] as const)}
                onChange={setEffect}
              />
            </View>
            {target === "group" || target === "kind" ? (
              <View style={styles.fields}>
                {target === "group" ? (
                  <ShareField<string>
                    label={name("group")}
                    value={id}
                    options={groups}
                    onChange={setId}
                  />
                ) : (
                  <ShareField<Kind>
                    label={name("kind")}
                    value={kind}
                    options={options(kinds)}
                    onChange={setKind}
                  />
                )}
              </View>
            ) : null}
            {(target === "device" || target === "user") && (
              <FormTextInput
                key={target}
                accessibilityLabel={name(target)}
                initialValue={id}
                autoCapitalize="none"
                placeholder={name(target) + " UUID"}
                onChangeText={setId}
              />
            )}
            <View style={ui.row}>
              <Text style={[ui.fill, ui.meta]}>
                {name("preview")}
                {" · "}
                <Text style={styles.preview}>
                  {preview} → {name(effect)}
                </Text>
              </Text>
              <Button
                size="sm"
                variant="default"
                style={ui.primary}
                textStyle={ui.primaryText}
                onPress={add}
                disabled={!subject || busy || !selectedScope || data.rules.length >= 64}
              >
                {name("add")}
              </Button>
            </View>
            <Text style={ui.meta}>{name("priority")}</Text>
          </View>
          {data.rules.map((rule, i) => {
            const Icon = rule.allow ? Check : Ban;
            const resource =
              scopes.find((s) => s.value === (rule.shareId ?? ""))?.label ?? rule.shareId;
            return (
              <View key={JSON.stringify([i, rule])} style={[ui.item, styles.rule]}>
                <Icon
                  size={14}
                  color={rule.allow ? theme.colors.accentBright : theme.colors.statusDanger}
                />
                <View style={ui.fill}>
                  <Text style={ui.text}>
                    {describe(rule.subject)} · {name(rule.operation)}
                  </Text>
                  <Text style={ui.meta}>
                    {resource} · {name(rule.when)}
                  </Text>
                </View>
                <Text style={[ui.badge, rule.allow ? ui.positive : ui.danger]}>
                  {name(rule.allow ? "allow" : "deny")}
                </Text>
                <Pressable
                  style={styles.remove}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={
                    name("remove") + " · " + describe(rule.subject) + " · " + name(rule.operation)
                  }
                  disabled={busy}
                  onPress={() => remove(i)}
                >
                  <Trash2 color={theme.colors.foregroundMuted} size={14} />
                </Pressable>
              </View>
            );
          })}
          <Text style={[ui.meta, styles.note]}>{name("ruleLimits")}</Text>
          {data.recentDenials.length > 0 && (
            <View style={ui.section}>
              <View style={ui.inset}>
                <SectionHeading title={name("recentDenials")} />
              </View>
              {data.recentDenials.map((denial, index) => (
                <View key={denial.at + "-" + index} style={[ui.item, styles.denial]}>
                  <Text style={ui.meta}>
                    {new Date(denial.at).toLocaleTimeString(i18n.resolvedLanguage, {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </Text>
                  <Text selectable style={[ui.fill, styles.preview]}>
                    {[
                      denial.displayName || name("user"),
                      denial.deviceName,
                      actionLabel(denial.method),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                  <Text style={[ui.meta, styles.context]}>
                    {[
                      scopes.find((s) => s.value === denial.shareId)?.label,
                      t("sharing.guestBy", { id: denial.userId.slice(0, 8) }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </>
      )}
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  builder: { padding: 12, gap: 10, marginBottom: 6 },
  fields: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  preview: { fontSize: 13, color: theme.colors.foreground, lineHeight: 19 },
  note: { marginTop: 7, paddingHorizontal: 12 },
  remove: { padding: 6 },
  rule: { minHeight: 52, paddingVertical: 6 },
  denial: { minHeight: 44 },
  context: { maxWidth: "43%", textAlign: "right" },
}));
