import { useState, useCallback, useMemo } from "react";
import { keepPreviousData, useQuery, type QueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { ComboboxOption } from "@/components/ui/combobox";
import type { ToastApi } from "@/components/toast-host";
import { invalidateCheckoutGitQueriesForClient } from "@/git/query-keys";
import { branchOption } from "@/git/branch-options";
import { createBranchSwitcherOperations } from "@/git/branch-switcher-operations";
import { confirmDialog } from "@/utils/confirm-dialog";

/** The picker lists this many branches; the filter reaches the rest. */
const BRANCH_LIMIT = 200;

interface UseBranchSwitcherInput {
  client: DaemonClient | null;
  normalizedServerId: string;
  normalizedWorkspaceId: string;
  workspaceDirectory: string | null;
  currentBranchName: string | null;
  isGitCheckout: boolean;
  isConnected: boolean;
  toast: ToastApi;
  queryClient: QueryClient;
}

interface UseBranchSwitcherResult {
  branchOptions: ComboboxOption[];
  /** The host has not yet answered for the current filter text. */
  isLoadingBranches: boolean;
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  /** The picker's filter text; the host filters by it, so every branch can be reached. */
  setSearchQuery: (query: string) => void;
  handleBranchSelect: (branchId: string) => void;
  invalidateStashAndCheckout: () => Promise<void>;
}

export function useBranchSwitcher({
  client,
  normalizedServerId,
  normalizedWorkspaceId,
  workspaceDirectory,
  currentBranchName,
  isGitCheckout,
  isConnected,
  toast,
  queryClient,
}: UseBranchSwitcherInput): UseBranchSwitcherResult {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const query = searchQuery.trim();

  // Git operations are bound to the workspace directory; the opaque workspace id is
  // used only for query cache identity below, never as a cwd.
  const operations = useMemo(
    () =>
      client && workspaceDirectory
        ? createBranchSwitcherOperations(client, workspaceDirectory)
        : null,
    [client, workspaceDirectory],
  );

  const branchSuggestionsQuery = useQuery({
    queryKey: ["branchSuggestions", normalizedServerId, normalizedWorkspaceId, query],
    queryFn: async () => {
      if (!operations) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      const payload = await operations.getBranchSuggestions(BRANCH_LIMIT, query);
      if (payload.error) {
        throw new Error(payload.error);
      }
      return payload.branches ?? [];
    },
    enabled: isOpen && isGitCheckout && Boolean(operations) && isConnected,
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 15_000,
  });

  const branchOptions = useMemo<ComboboxOption[]>(() => {
    const branches = branchSuggestionsQuery.data ?? [];
    return branches.map(branchOption);
  }, [branchSuggestionsQuery.data]);
  // The rows of the previous filter stand in while the host answers the new one; when none of
  // them match it, the list is still loading, not empty. A host that is not being asked is not
  // loading either.
  const isLoadingBranches =
    branchSuggestionsQuery.isFetching &&
    (branchSuggestionsQuery.isPending || branchSuggestionsQuery.isPlaceholderData);

  const stashListQueryKey = useMemo(
    () => ["stashList", normalizedServerId, normalizedWorkspaceId] as const,
    [normalizedServerId, normalizedWorkspaceId],
  );

  const invalidateStashAndCheckout = useCallback(async () => {
    if (!workspaceDirectory) return;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: stashListQueryKey }),
      invalidateCheckoutGitQueriesForClient(queryClient, {
        serverId: normalizedServerId,
        cwd: workspaceDirectory,
      }),
    ]);
  }, [queryClient, stashListQueryKey, normalizedServerId, workspaceDirectory]);

  const maybeRestoreStashForBranch = useCallback(
    async (branchId: string) => {
      if (!operations) return;
      try {
        const stashPayload = await operations.listPaseoStashes();
        const targetStash = stashPayload.entries.find((e) => e.branch === branchId);
        if (!targetStash) return;
        const shouldRestore = await confirmDialog({
          title: t("branchSwitcher.restoreStashTitle"),
          message: t("branchSwitcher.restoreStashMessage"),
          confirmLabel: t("branchSwitcher.restore"),
          cancelLabel: t("branchSwitcher.later"),
        });
        if (!shouldRestore) return;
        const popPayload = await operations.popStash(targetStash.index);
        if (popPayload.error) {
          toast.error(popPayload.error.message);
        } else {
          toast.show(t("branchSwitcher.stashRestored"));
        }
        await invalidateStashAndCheckout();
      } catch {
        // Non-critical — user can still restore on next branch switch
      }
    },
    [operations, invalidateStashAndCheckout, toast, t],
  );

  // The stash was only a means to the switch. When the switch is refused after all, the changes
  // go back into the working tree; left in the stash they would look lost, since the restore
  // offer only follows a switch to the branch they were stashed on. Answers whether changes are
  // still in the stash.
  //
  // Only a stash that was not there before the save is put back: Git reports success for a save
  // that had nothing to store, and an older stash of this branch is not what the user just set
  // aside.
  const restoreStashAfterFailedSwitch = useCallback(
    async (stashesBefore: number): Promise<boolean> => {
      if (!operations) return false;
      let kept: boolean;
      try {
        const stashes = await operations.listPaseoStashes();
        // The host lists the newest stash first.
        const saved = stashes.entries.length > stashesBefore ? stashes.entries[0] : undefined;
        if (!saved) {
          kept = false;
        } else if (currentBranchName && saved.branch === currentBranchName) {
          kept = Boolean((await operations.popStash(saved.index)).error);
        } else {
          kept = true;
        }
      } catch {
        kept = true;
      }
      await invalidateStashAndCheckout();
      return kept;
    },
    [operations, currentBranchName, invalidateStashAndCheckout],
  );

  const stashAndSwitch = useCallback(
    async (branchId: string) => {
      if (!operations) return;
      const shouldStash = await confirmDialog({
        title: t("branchSwitcher.uncommittedTitle"),
        message: t("branchSwitcher.uncommittedMessage"),
        confirmLabel: t("branchSwitcher.stashAndSwitch"),
        cancelLabel: t("common.actions.cancel"),
      });
      if (!shouldStash) return;

      try {
        const stashesBefore = (await operations.listPaseoStashes()).entries.length;
        const stashPayload = await operations.saveStash(currentBranchName ?? undefined);
        if (stashPayload.error) {
          toast.error(stashPayload.error.message);
          return;
        }
        await invalidateStashAndCheckout();
        const switchPayload = await operations.switchBranch(branchId);
        if (switchPayload.error) {
          const kept = await restoreStashAfterFailedSwitch(stashesBefore);
          // One toast: a second would replace the reason the switch was refused.
          const reason = switchPayload.error.message;
          toast.error(kept ? `${reason} ${t("branchSwitcher.stashKept")}` : reason);
          return;
        }
        await invalidateStashAndCheckout();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("branchSwitcher.failedToStash"));
      }
    },
    [
      operations,
      currentBranchName,
      invalidateStashAndCheckout,
      restoreStashAfterFailedSwitch,
      toast,
      t,
    ],
  );

  const handleBranchSelect = useCallback(
    (branchId: string) => {
      if (branchId === currentBranchName) return;

      void (async () => {
        if (!operations) return;
        try {
          const payload = await operations.switchBranch(branchId);
          if (payload.error) {
            // If the error is about uncommitted changes, offer the stash dialog
            if (payload.error.message.toLowerCase().includes("uncommitted")) {
              await stashAndSwitch(branchId);
              return;
            }
            toast.error(payload.error.message);
            return;
          }
          // Success — refresh and check for stashes on the target branch
          await invalidateStashAndCheckout();
          await maybeRestoreStashForBranch(branchId);
        } catch (err) {
          toast.error(err instanceof Error ? err.message : t("branchSwitcher.failedToSwitch"));
        }
      })();
    },
    [
      operations,
      currentBranchName,
      invalidateStashAndCheckout,
      maybeRestoreStashForBranch,
      stashAndSwitch,
      t,
      toast,
    ],
  );

  return {
    branchOptions,
    isLoadingBranches,
    isOpen,
    setIsOpen,
    setSearchQuery,
    handleBranchSelect,
    invalidateStashAndCheckout,
  };
}
