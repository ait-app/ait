import { normalizeWorkspacePath } from "@/utils/workspace-identity";

/**
 * The one spelling of a checkout directory that cache keys use.
 *
 * A host addresses its pushes by the directory it recorded for a workspace, which can end with
 * a separator or use backslashes, while screens read the directory as the session store
 * normalized it. Keys built from either must name the same cache entry: otherwise a pushed
 * checkout or pull request status is stored where no screen reads it, and the screen keeps
 * what it fetched until it is refreshed by hand.
 */
export function checkoutCacheDirectory(cwd: string): string {
  return normalizeWorkspacePath(cwd) ?? "";
}
