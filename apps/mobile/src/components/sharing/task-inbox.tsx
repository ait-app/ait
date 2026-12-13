import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { HubShare } from "@ait/client/internal/hub";
import { SettingsCard, SettingsRow, SettingsSection, SettingsSelect } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { useHostRuntimeClient } from "@/runtime/host-runtime";

type Provider = "codex" | "claude";
export function TaskInbox({ share }: { share: HubShare }) {
  const client = useHostRuntimeClient(`shared:${share.shareId}`);
  const { t } = useTranslation();
  const [provider, setProvider] = useState<Provider>("codex");
  const [workspaceId, setWorkspace] = useState("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<{ id: string; title: string; status: string }[]>([]);
  const [version, refresh] = useState(0);
  const [reset, clear] = useState(0);
  useEffect(() => {
    let active = true;
    if (!client) return;
    setError(null);
    void client
      .listSharedTasks()
      .then((result) => {
        if (active) setTasks(result.tasks);
      })
      .catch(() => {
        if (active) setError(t("sharing.listError"));
      });
    return () => {
      active = false;
    };
  }, [client, t, version]);
  async function submit() {
    if (!client || busy || !prompt.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { id } = await client.submitSharedTask({
        prompt: prompt.trim(),
        provider,
        workspaceId: workspaceId.trim() || undefined,
      });
      setTasks((current) => [
        { id, title: prompt.trim().split("\n")[0], status: "initializing" },
        ...current,
      ]);
      clear((n) => n + 1);
      setPrompt("");
      refresh((n) => n + 1);
    } catch {
      setError(t("sharing.updateError"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingsSection
      title={share.displayName || share.hostName}
      description={t("sharing.submitHint")}
    >
      <SettingsCard>
        {share.resourceKind !== "workspace" ? (
          <SettingsRow label={t("sharing.scope.workspace")}>
            <FormTextInput
              accessibilityLabel={t("sharing.scope.workspace")}
              placeholder="Workspace ID"
              onChangeText={setWorkspace}
              autoCapitalize="none"
            />
          </SettingsRow>
        ) : null}
        <SettingsSelect<Provider>
          label="Provider"
          value={provider}
          options={[
            { value: "codex", label: "Codex" },
            { value: "claude", label: "Claude" },
          ]}
          onValueChange={setProvider}
        />
        <FormTextInput
          resetKey={reset}
          editable={!busy}
          multiline
          accessibilityLabel={t("sharing.prompt")}
          placeholder={t("sharing.prompt")}
          onChangeText={setPrompt}
        />
        <SettingsRow
          label={t("sharing.ownTasks")}
          error={!client ? t("sharing.hostUnavailable") : error}
        >
          <Button
            size="sm"
            disabled={busy || !prompt.trim() || !client}
            onPress={() => void submit()}
          >
            {t("sharing.submit")}
          </Button>
        </SettingsRow>
        {tasks.map((task) => (
          <SettingsRow
            key={task.id}
            label={task.title || task.id}
            hint={t(`sharing.taskStatus.${task.status}`)}
          />
        ))}
        <Button
          size="sm"
          variant="ghost"
          disabled={!client || busy}
          onPress={() => refresh((n) => n + 1)}
        >
          {t("sharing.refresh")}
        </Button>
      </SettingsCard>
    </SettingsSection>
  );
}
