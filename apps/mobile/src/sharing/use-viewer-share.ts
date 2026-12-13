import { useHubServices } from "@/runtime/hub-service-store";

/** Use the same incoming grant for the sidebar badge and the conversation's read-only state. */
export function useViewerShare(serverId: string) {
  return useHubServices((state) =>
    serverId.startsWith("shared:")
      ? state.snapshot?.shares?.find(
          (share) => share.permission === "read" && `shared:${share.shareId}` === serverId,
        )
      : undefined,
  );
}
