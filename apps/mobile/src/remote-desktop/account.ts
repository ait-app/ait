import { useFetchQuery } from "@/data/query";
import { listenToDesktopEvent } from "@/desktop/electron/events";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import { useAccountState } from "@/runtime/account-state";

interface DesktopDevice {
  nodeId: string;
  displayName: string;
}

export function useAccountDesktops() {
  const center = useAccountState((state) => state.center);
  const accountId = useAccountState((state) => state.accountId);
  return useFetchQuery({
    queryKey: ["account-desktop-devices", center, accountId],
    queryFn: () => invokeDesktopCommand<{ devices: DesktopDevice[] }>("account_desktop_list"),
    dataShape: "value",
    staleTimeMs: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

export function accountDesktopClient(nodeId: string) {
  return {
    getDesktopConfig: () =>
      invokeDesktopCommand<{ iceServers: RTCIceServer[] }>("account_desktop_ice", { nodeId }),
    requestDesktopSession: (offer: string, control: boolean, sessionId: string) =>
      invokeDesktopCommand<{ sessionId: string; answer: string }>("account_desktop_offer", {
        nodeId,
        sessionId,
        offer,
        control,
      }),
    closeDesktopSession: (sessionId: string) =>
      invokeDesktopCommand("account_desktop_close", { sessionId }),
    onSessionEnded: (handler: (event: { sessionId: string; code?: string }) => void) =>
      listenToDesktopEvent("desktop-session-ended", handler),
  };
}

export type AccountDesktopClient = ReturnType<typeof accountDesktopClient>;
