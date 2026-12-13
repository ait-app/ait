import { useEffect, useReducer } from "react";
import { useIsFocused } from "@react-navigation/native";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { useAppVisible } from "@/hooks/use-app-visible";
import { useRetainedPanelActive } from "@/hooks/use-retained-panel-active";
import { useStableEvent } from "@/hooks/use-stable-event";

const RUNNING_INTERVAL = 1500;
const IDLE_INTERVAL = 12000;

// Narrow guest grants cannot subscribe to the workspace stream. Read again on
// focus, and schedule each subsequent read only after the previous one settles.
export function useSharePoll<T>(
  client: DaemonClient | null | undefined,
  resourceKey: string,
  read: (connection: DaemonClient) => Promise<T>,
  apply: (result: T) => boolean,
  onError: () => void,
) {
  const visible = useAppVisible();
  const focused = useIsFocused();
  const active = useRetainedPanelActive();
  const [version, refresh] = useReducer((n: number) => n + 1, 0);
  const load = useStableEvent(read);
  const accept = useStableEvent(apply);
  const fail = useStableEvent(onError);
  useEffect(() => {
    if (!visible || !focused || !active || !client) return;
    const connection = client;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      let running = false;
      try {
        const result = await load(connection);
        if (disposed) return;
        running = accept(result);
      } catch {
        if (disposed) return;
        fail();
      }
      timer = setTimeout(poll, running ? RUNNING_INTERVAL : IDLE_INTERVAL);
    }
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [visible, focused, active, client, resourceKey, version, load, accept, fail]);
  return refresh;
}
