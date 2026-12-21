import { useMemo } from "react";
import type { ForgeRef } from "@/git/forge-refs";
import { useCheckoutStatusQuery } from "@/git/use-status-query";
import { resolveForgeLinkRef } from "./model";

export interface ForgeLinkTarget {
  serverId: string;
  cwd: string;
  forgeRef: ForgeRef;
}

/**
 * The issue or change request a link shown in a workspace points at, kept current with the
 * workspace's checkout status. It asks for that status when no other view has, so a link resolves
 * in a conversation whose Git panel was never opened. A link to another repository, or one in a
 * workspace that is not a Git checkout, resolves to nothing and stays an ordinary link.
 */
export function useForgeLinkTarget(
  href: string,
  { serverId, cwd }: { serverId: string; cwd: string },
): ForgeLinkTarget | null {
  const { status } = useCheckoutStatusQuery({ serverId, cwd });
  const remoteUrl = status?.isGit ? status.remoteUrl : null;
  return useMemo(() => {
    const forgeRef = resolveForgeLinkRef(href, remoteUrl);
    return forgeRef ? { serverId, cwd, forgeRef } : null;
  }, [cwd, href, remoteUrl, serverId]);
}
