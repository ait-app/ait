import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useFetchQuery } from "@/data/query";
import { Button } from "@/components/ui/button";
import { bindDesktopInput } from "./input";
import { openDesktopSession, type DesktopStage, type DesktopViewerProps } from "./session";

type ActiveSession = ReturnType<typeof openDesktopSession>;

function errorKey(error: unknown) {
  if (!(error instanceof Error)) return undefined;
  const value = "code" in error && typeof error.code === "string" ? error.code : error.message;
  // Electron wraps errors thrown by the main IPC handler, preserving the final code.
  const code = value
    .trim()
    .split(/[:\s]+/)
    .at(-1);
  switch (code) {
    case "closed":
    case "desktopConnectionLost":
      return "remoteDesktop.lost" as const;
    case "desktopNoNetwork":
      return "remoteDesktop.network" as const;
    case "desktop_denied":
      return "remoteDesktop.declined" as const;
    case "desktop_unavailable":
      return "remoteDesktop.timeout" as const;
    case "resource_exhausted":
      return "remoteDesktop.busy" as const;
    default:
      return undefined;
  }
}

export function DesktopViewer({ nodeId, client }: DesktopViewerProps) {
  const { t } = useTranslation();
  const [stage, setStage] = useState<DesktopStage | null>(null);
  const [control, setControl] = useState(false);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<Error>();
  const video = useRef<HTMLVideoElement>(null);
  const active = useRef<ActiveSession | null>(null);
  const starting = useRef<AbortController | null>(null);
  const runnable = typeof RTCPeerConnection !== "undefined";
  const config = useFetchQuery({
    queryKey: ["remote-desktop-config", nodeId],
    queryFn: () => client.getDesktopConfig(),
    enabled: runnable,
    dataShape: "value",
    staleTimeMs: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    const leave = () => {
      starting.current?.abort();
      starting.current = null;
      active.current?.close();
    };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [client]);
  useEffect(() => {
    const element = video.current;
    if (!element || !stream) return;
    element.srcObject = stream;
    const unbind = control
      ? bindDesktopInput(element, (input) => active.current?.send(input))
      : null;
    return () => {
      unbind?.();
      element.srcObject = null;
    };
  }, [stream, control]);

  const start = async (withControl: boolean) => {
    if (active.current || starting.current || config.isFetching) return;
    const attempt = new AbortController();
    starting.current = attempt;
    setError(undefined);
    // Get fresh short-lived relay credentials for every connection attempt.
    const { data, error: configError } = await config.refetch();
    if (attempt.signal.aborted) return;
    starting.current = null;
    if (configError || !data) return;
    if (active.current) return;
    setControl(withControl);
    try {
      active.current = openDesktopSession({
        client,
        control: withControl,
        iceServers: data.iceServers,
        onVideo: setStream,
        onStage: (next, requestCode) => {
          setStage(next);
          if (requestCode) setCode(requestCode);
        },
        onEnd: (reason) => {
          active.current = null;
          setStream(null);
          setStage(null);
          setError(reason);
        },
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error(String(reason)));
    }
  };
  const finePointer =
    typeof window !== "undefined" && window.matchMedia("(any-pointer: fine)").matches;
  const canStart = runnable && Boolean(config.data) && !config.isFetching;
  const notice = !runnable
    ? t("remoteDesktop.desktopRequired")
    : stage
      ? t(`remoteDesktop.${stage}`, { code })
      : config.isFetching
        ? t("remoteDesktop.loading")
        : !config.data
          ? t("remoteDesktop.unavailable")
          : t("remoteDesktop.consent");
  const failure = error ?? config.error;
  const key = errorKey(failure);
  const details = key ? t(key) : failure?.message;
  return (
    <View style={styles.body}>
      <View style={styles.bar}>
        <Text style={[styles.notice, styles.status]} accessibilityLiveRegion="polite">
          {notice}
        </Text>
        {stage ? (
          <Button variant="outline" size="sm" onPress={() => active.current?.close()}>
            {t("remoteDesktop.disconnect")}
          </Button>
        ) : (
          <>
            <Button size="sm" disabled={!canStart} onPress={() => void start(false)}>
              {t("remoteDesktop.watch")}
            </Button>
            {finePointer ? (
              <Button
                variant="outline"
                size="sm"
                disabled={!canStart}
                onPress={() => void start(true)}
              >
                {t("remoteDesktop.control")}
              </Button>
            ) : null}
            {runnable && !config.data && !config.isFetching ? (
              <Button variant="outline" size="sm" onPress={() => void config.refetch()}>
                {t("remoteDesktop.retry")}
              </Button>
            ) : null}
          </>
        )}
      </View>
      {details ? (
        <Text style={styles.error} accessibilityRole="alert">
          {details}
        </Text>
      ) : null}
      {stream ? (
        <>
          <video
            ref={video}
            autoPlay
            playsInline
            muted
            disablePictureInPicture
            aria-label={t("remoteDesktop.title")}
            data-desktop-control={control}
            tabIndex={control ? 0 : -1}
            style={{
              width: "100%",
              minHeight: 0,
              flex: "1 1 0",
              objectFit: "contain",
              background: "black",
            }}
          />
          {control ? <Text style={styles.notice}>{t("remoteDesktop.keys")}</Text> : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { flex: 1, minHeight: 0, padding: theme.spacing[4], gap: theme.spacing[3] },
  bar: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2], flexWrap: "wrap" },
  status: { flexGrow: 1 },
  notice: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },
}));
