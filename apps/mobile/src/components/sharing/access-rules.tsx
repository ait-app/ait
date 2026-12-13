import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AccessRule, RecentDenial, ShareGroup, ShareSetting } from "@ait/protocol/messages";
import { SettingsCard, SettingsRow, SettingsSection, SettingsSelect } from "@/components/settings";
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
  const { t, i18n } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const [data, setData] = useState<Data | null>(null);
  const [version, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<Target>("everyone");
  const [id, setId] = useState("");
  const [kind, setKind] = useState<Kind>("web");
  const [operation, setOperation] = useState<AccessRule["operation"]>("terminal");
  const [scope, setScope] = useState("");
  const [when, setWhen] = useState<AccessRule["when"]>("always");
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
  return (
    <SettingsSection
      title={name("rules")}
      description={name("priority")}
      trailing={
        <Button
          disabled={busy || !client}
          variant="ghost"
          size="sm"
          onPress={() => refresh((n) => n + 1)}
        >
          {name("refresh")}
        </Button>
      }
    >
      {error || !client ? (
        <SettingsRow label={name("rules")} error={error ?? t("sharing.hostUnavailable")} />
      ) : null}
      {data ? (
        <>
          <SettingsCard>
            {data.rules.map((rule, i) => (
              <SettingsRow
                key={JSON.stringify([i, rule])}
                label={[
                  name(rule.allow ? "allow" : "deny"),
                  describe(rule.subject),
                  name(rule.operation),
                ].join(" · ")}
                hint={[
                  scopes.find((s) => s.value === (rule.shareId ?? ""))?.label ?? rule.shareId,
                  name(rule.when),
                ].join(" · ")}
              >
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onPress={() => void save(data.rules.filter((_, index) => index !== i))}
                >
                  {name("remove")}
                </Button>
              </SettingsRow>
            ))}
          </SettingsCard>
          <SettingsCard>
            <SettingsSelect
              label={name("who")}
              value={target}
              options={options(subjects)}
              onValueChange={(next) => {
                setTarget(next);
                setId(next === "group" ? (groups[0]?.value ?? "") : "");
              }}
            />
            {target === "group" ? (
              <SettingsSelect
                label={name("group")}
                value={id}
                options={groups}
                onValueChange={setId}
              />
            ) : null}
            {target === "kind" ? (
              <SettingsSelect<Kind>
                label={name("kind")}
                value={kind}
                options={options(kinds)}
                onValueChange={setKind}
              />
            ) : null}
            {target === "device" || target === "user" ? (
              <SettingsRow label={name(target)}>
                <FormTextInput
                  key={target}
                  accessibilityLabel={name(target)}
                  initialValue={id}
                  autoCapitalize="none"
                  placeholder="UUID"
                  onChangeText={setId}
                />
              </SettingsRow>
            ) : null}
            <SettingsSelect<AccessRule["operation"]>
              label={name("operation")}
              value={operation}
              options={options(operations)}
              onValueChange={setOperation}
            />
            <SettingsSelect
              label={name("where")}
              value={scope}
              options={scopes}
              onValueChange={setScope}
            />
            <SettingsSelect<AccessRule["when"]>
              label={name("when")}
              value={when}
              options={options(times)}
              onValueChange={setWhen}
            />
            <SettingsSelect<"allow" | "deny">
              label={name("effect")}
              value={effect}
              options={options(["deny", "allow"] as const)}
              onValueChange={setEffect}
            />
            <SettingsRow
              label={[
                name(effect),
                subject ? describe(subject) : name(target),
                name(operation),
              ].join(" · ")}
            >
              <Button
                disabled={!subject || busy || data.rules.length >= 64}
                size="sm"
                onPress={() => {
                  if (subject)
                    void save([
                      ...data.rules,
                      {
                        subject,
                        operation,
                        shareId: scope || null,
                        when,
                        allow: effect === "allow",
                      },
                    ]);
                }}
              >
                {name("add")}
              </Button>
            </SettingsRow>
          </SettingsCard>
          {data.recentDenials.length ? (
            <SettingsSection title={name("recentDenials")}>
              <SettingsCard>
                {data.recentDenials.map((denial, index) => (
                  <SettingsRow
                    key={`${denial.at}-${index}`}
                    label={[
                      denial.displayName,
                      t("sharing.guestBy", { id: denial.userId.slice(0, 8) }),
                      denial.deviceName,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    hint={[
                      new Date(denial.at).toLocaleTimeString(i18n.resolvedLanguage, {
                        hour: "2-digit",
                        minute: "2-digit",
                      }),
                      scopes.find((s) => s.value === denial.shareId)?.label,
                      actionLabel(denial.method),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  />
                ))}
              </SettingsCard>
            </SettingsSection>
          ) : null}
        </>
      ) : null}
    </SettingsSection>
  );
}
