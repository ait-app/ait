import { create } from "zustand";

// One-shot workspace navigation carries a reference only. Resolve it again as
// the account currently signed into the destination Tasks screen.
export const useGithubTarget = create<{
  target?: { serverId: string; projectId: string; url: string };
}>(() => ({}));
