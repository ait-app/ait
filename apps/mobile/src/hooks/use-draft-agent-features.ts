import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { AgentProvider, AgentSessionConfig } from "@ait/protocol/agent-types";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { mergeProviderPreferences, useFormPreferences } from "./use-form-preferences";
import {
  applyFeatureValues,
  pruneFeatureValues,
  resolveFeatureValues,
} from "./feature-preferences";

type DraftFeatureConfig = Pick<
  AgentSessionConfig,
  "provider" | "cwd" | "modeId" | "model" | "thinkingOptionId"
>;

export function useDraftAgentFeatures(input: {
  serverId: string | null | undefined;
  provider: AgentProvider | null;
  cwd: string | null | undefined;
  modeId: string | null | undefined;
  modelId: string | null | undefined;
  thinkingOptionId: string | null | undefined;
  initialFeatureValues?: Record<string, unknown>;
}) {
  const { t } = useTranslation();
  const { serverId, provider, cwd, modeId, modelId, thinkingOptionId, initialFeatureValues } =
    input;
  const [localFeatureValues, setLocalFeatureValues] = useState<Record<string, unknown>>(
    () => initialFeatureValues ?? {},
  );
  const [editingEnvironment, setEditingEnvironment] = useState(false);
  const [snapshotProvider, setSnapshotProvider] = useState<AgentProvider | undefined>();
  const client = useHostRuntimeClient(serverId ?? "");
  const isConnected = useHostRuntimeIsConnected(serverId ?? "");
  const { preferences, updatePreferences } = useFormPreferences();
  const normalizedCwd = cwd?.trim() || "";
  const normalizedProvider = provider ?? null;
  const previousProviderRef = useRef<AgentProvider | null>(normalizedProvider);
  const persistedFeatureValues = useMemo(
    () =>
      provider && provider !== "codex-cloud"
        ? (preferences.providerPreferences?.[provider]?.featureValues ?? {})
        : {},
    [preferences.providerPreferences, provider],
  );

  const draftConfig = useMemo<DraftFeatureConfig | null>(() => {
    if (!normalizedProvider || !normalizedCwd) {
      return null;
    }

    return {
      provider: normalizedProvider,
      cwd: normalizedCwd,
      ...(modeId ? { modeId } : {}),
      ...(modelId ? { model: modelId } : {}),
      ...(thinkingOptionId ? { thinkingOptionId } : {}),
    };
  }, [modeId, modelId, normalizedCwd, normalizedProvider, thinkingOptionId]);

  const featuresQuery = useQuery({
    queryKey: [
      "providerFeatures",
      serverId ?? null,
      normalizedProvider,
      normalizedCwd || null,
      modeId ?? null,
      modelId ?? null,
      thinkingOptionId ?? null,
    ],
    enabled: Boolean(serverId && client && isConnected && draftConfig),
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      if (!client || !draftConfig) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const payload = await client.listProviderFeatures(draftConfig);
      if (payload.error) {
        throw new Error(payload.error);
      }
      return payload;
    },
  });
  const availableFeaturesRaw = featuresQuery.data?.features;
  const availableFeatures = useMemo(() => availableFeaturesRaw ?? [], [availableFeaturesRaw]);
  const featureValues = useMemo(
    () =>
      // Submitting during a feature refresh must not switch a saved environment to GitHub.
      availableFeaturesRaw === undefined &&
      (snapshotProvider === normalizedProvider || normalizedProvider === "codex-cloud")
        ? localFeatureValues
        : resolveFeatureValues({
            features: availableFeatures,
            persistedFeatureValues,
            localFeatureValues,
          }),
    [
      availableFeatures,
      availableFeaturesRaw,
      localFeatureValues,
      normalizedProvider,
      persistedFeatureValues,
      snapshotProvider,
    ],
  );

  const features = useMemo(() => {
    const resolved = applyFeatureValues(availableFeatures, featureValues);
    if (provider !== "codex-cloud") return resolved;
    return resolved.map((feature) => {
      if (feature.id !== "environmentId" || feature.type !== "select") return feature;
      const selected = feature.value;
      return {
        ...feature,
        label: t("agentControls.cloud.label"),
        options: [
          { id: "auto", label: t("agentControls.cloud.auto") },
          ...(selected && selected !== "auto" ? [{ id: selected, label: selected }] : []),
          { id: "__enter__", label: t("agentControls.cloud.enter") },
        ],
      };
    });
  }, [availableFeatures, featureValues, provider, t]);

  useEffect(() => {
    const previousProvider = previousProviderRef.current;
    previousProviderRef.current = normalizedProvider;
    if (previousProvider === null) {
      return;
    }
    if (previousProvider !== normalizedProvider) {
      setEditingEnvironment(false);
      setLocalFeatureValues({});
      setSnapshotProvider(undefined);
    }
  }, [normalizedProvider]);

  useEffect(() => {
    if (availableFeaturesRaw === undefined) {
      return;
    }
    const next = pruneFeatureValues(localFeatureValues, availableFeatures);
    setSnapshotProvider(undefined);
    if (next !== localFeatureValues) {
      setLocalFeatureValues(next);
    }
  }, [availableFeatures, availableFeaturesRaw, localFeatureValues]);

  const effectiveFeatureValues = Object.keys(featureValues).length > 0 ? featureValues : undefined;
  const setFeatureValue = useCallback(
    (featureId: string, value: unknown) => {
      const cloud = provider === "codex-cloud" && featureId === "environmentId";
      if (cloud && value === "__enter__") {
        setEditingEnvironment(true);
        return;
      }
      setLocalFeatureValues((current) => {
        if (Object.is(current[featureId], value)) {
          return current;
        }

        return { ...current, [featureId]: value };
      });
      // Each draft selects its own Cloud checkout, even across hosts with the same provider.
      if (!provider || cloud) {
        return;
      }
      void updatePreferences((current) =>
        mergeProviderPreferences({
          preferences: current,
          provider,
          updates: {
            featureValues: {
              [featureId]: value,
            },
          },
        }),
      ).catch((error) => {
        console.warn("[useDraftAgentFeatures] persist feature preference failed", error);
      });
    },
    [provider, updatePreferences],
  );

  const applyProfileFeatureValues = useCallback(
    (values: Record<string, unknown>, targetProvider?: AgentProvider) => {
      // A snapshot may switch provider in the same render. That deliberate replacement must not
      // be mistaken for an ordinary provider switch and cleared by the reset effect above.
      if (targetProvider) previousProviderRef.current = targetProvider;
      setSnapshotProvider(targetProvider);
      setLocalFeatureValues(values);
    },
    [],
  );

  const cloudEnvironmentEditor = useMemo(() => {
    if (!editingEnvironment || provider !== "codex-cloud") return undefined;
    const id = featureValues.environmentId;
    return {
      initialValue: typeof id === "string" && id !== "auto" ? id : "",
      close: () => setEditingEnvironment(false),
    };
  }, [editingEnvironment, featureValues.environmentId, provider]);

  return {
    cloudEnvironmentEditor,
    features,
    computerUseAvailable: featuresQuery.data?.computerUseAvailable,
    featureValues: effectiveFeatureValues,
    isLoading: featuresQuery.isLoading,
    setFeatureValue,
    applyProfileFeatureValues,
  };
}
