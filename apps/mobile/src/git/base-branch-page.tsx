import { useCallback, useState, type ReactElement } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { MenuHint, MenuItem, MenuSeparator, MenuTextField } from "@/components/ui/menu";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import type { GitControlBase } from "@/git/control";

/** A page lists this many branches; the filter reaches the rest. */
const BRANCH_LIMIT = 30;

/**
 * The Git panel page that picks the branch a workspace compares with, merges into, opens its
 * pull request against and resets to. The host filters, so a repository's branch count does not
 * decide how long the page is.
 */
export function BaseBranchPage({ base }: { base: GitControlBase }): ReactElement {
  const { t } = useTranslation();
  const { serverId, cwd } = base;
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const [filter, setFilter] = useState("");
  const query = filter.trim();
  const canAsk = Boolean(client) && isConnected;

  const branches = useQuery({
    queryKey: ["checkoutBaseBranches", serverId, cwd, query],
    queryFn: async () => {
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      const payload = await client.getBranchSuggestions({
        cwd,
        limit: BRANCH_LIMIT,
        ...(query ? { query } : {}),
      });
      if (payload.error) {
        throw new Error(payload.error);
      }
      return payload.branches;
    },
    enabled: canAsk,
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 15_000,
  });

  const statusKey = branchListStatusKey({
    // A host that cannot be asked never answers, so it is not loading.
    isError: branches.isError || !canAsk,
    isPending: branches.isPending,
    data: branches.data,
  });

  return (
    <>
      <MenuTextField
        onChangeText={setFilter}
        placeholder={t("workspace.git.actions.baseBranch.searchPlaceholder")}
        autoFocus
        testID="changes-base-branch-filter"
      />
      <MenuSeparator />
      {branches.data?.map((branch) => (
        <BaseBranchOption
          key={branch}
          branch={branch}
          selected={branch === base.selected}
          onSelect={base.onSelect}
        />
      ))}
      {statusKey ? <MenuHint testID="changes-base-branch-status">{t(statusKey)}</MenuHint> : null}
    </>
  );
}

/** The line under the list when there is something to say about it. */
function branchListStatusKey(list: {
  isError: boolean;
  isPending: boolean;
  data: readonly string[] | undefined;
}): string | null {
  if (list.isError) return "workspace.git.actions.baseBranch.failedLoad";
  if (list.isPending) return "workspace.git.actions.baseBranch.loading";
  if (list.data?.length === 0) return "workspace.git.actions.baseBranch.empty";
  return null;
}

function BaseBranchOption({
  branch,
  selected,
  onSelect,
}: {
  branch: string;
  selected: boolean;
  onSelect: (branch: string) => void;
}): ReactElement {
  const handleSelect = useCallback(() => onSelect(branch), [branch, onSelect]);
  return (
    <MenuItem
      testID={`changes-base-branch-${branch}`}
      selected={selected}
      showSelectedCheck
      onSelect={handleSelect}
    >
      {branch}
    </MenuItem>
  );
}
