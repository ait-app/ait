import { useCallback, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { GitBranch } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import {
  Combobox,
  ComboboxItem,
  type ComboboxOption,
  type ComboboxProps,
} from "@/components/ui/combobox";
import { branchOption } from "@/git/branch-options";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { ToolbarLabelSelectTrigger } from "@/components/ui/toolbar-label-trigger";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

/** The picker lists this many branches; the filter reaches the rest. */
const BRANCH_LIMIT = 30;

const ThemedGitBranch = withUnistyles(GitBranch);

interface BaseBranchSwitcherProps {
  serverId: string;
  cwd: string;
  /** The branch the checkout compares with now; null when the host reports none. */
  selected: string | null;
  /** A choice is on its way to the host; another one waits for it. */
  pending?: boolean;
  onSelect: (branch: string) => void;
  testID?: string;
}

/**
 * Picks the branch a checkout compares with, merges into, opens its pull request against and
 * resets to. The host filters, so a repository's branch count does not decide what can be found.
 */
export function BaseBranchSwitcher({
  serverId,
  cwd,
  selected,
  pending = false,
  onSelect,
  testID = "changes-base-branch-switcher",
}: BaseBranchSwitcherProps) {
  const { t } = useTranslation();
  const anchorRef = useRef<View>(null);
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const [isOpen, setIsOpen] = useState(false);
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
    enabled: isOpen && canAsk,
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 15_000,
  });

  const options = useMemo<ComboboxOption[]>(
    () => (branches.data ?? []).map(branchOption),
    [branches.data],
  );

  const handleOpen = useCallback(() => setIsOpen(true), []);

  const leadingSlot = useMemo(
    () => <ThemedGitBranch size={14} uniProps={mutedIconColorMapping} />,
    [],
  );
  const renderOption = useCallback<NonNullable<ComboboxProps["renderOption"]>>(
    ({ option, selected: isSelected, active, onPress }) => (
      <ComboboxItem
        label={option.label}
        selected={isSelected}
        active={active}
        onPress={onPress}
        leadingSlot={leadingSlot}
      />
    ),
    [leadingSlot],
  );

  const title = t("workspace.git.actions.baseBranch.label");
  const emptyText = t(
    branchListStatusKey({
      // A host that cannot be asked never answers, so it is not loading.
      isError: branches.isError || !canAsk,
      // The rows of the previous filter stand in while the host answers the new one; when none
      // of them match it, the list is still loading, not empty.
      isPending: branches.isPending || (branches.isFetching && branches.isPlaceholderData),
    }),
  );

  return (
    <View ref={anchorRef} collapsable={false} style={styles.anchor}>
      <Tooltip delayDuration={300} enabledOnDesktop enabledOnMobile={false}>
        <TooltipTrigger asChild>
          <ToolbarLabelSelectTrigger
            testID={testID}
            label={selected ?? title}
            open={isOpen}
            onPress={handleOpen}
            disabled={pending}
            accessibilityRole="button"
            accessibilityLabel={
              selected
                ? t("workspace.git.actions.baseBranch.current", { branchName: selected })
                : title
            }
          />
        </TooltipTrigger>
        <TooltipContent side="bottom">
          <Text style={styles.tooltipText}>{t("workspace.git.actions.baseBranch.tooltip")}</Text>
        </TooltipContent>
      </Tooltip>
      <Combobox
        options={options}
        value={selected ?? ""}
        // The branch shown may be the default standing in for a recorded base that no longer
        // exists, so choosing it is still sent: that is how the stale record gets replaced.
        onSelect={onSelect}
        onSearchQueryChange={setFilter}
        searchable
        searchPlaceholder={t("workspace.git.actions.baseBranch.searchPlaceholder")}
        emptyText={emptyText}
        title={title}
        open={isOpen}
        onOpenChange={setIsOpen}
        anchorRef={anchorRef}
        desktopPlacement="bottom-start"
        desktopMinWidth={280}
        renderOption={renderOption}
      />
    </View>
  );
}

/** What the list says when it has no branch to show. */
function branchListStatusKey(list: { isError: boolean; isPending: boolean }): string {
  if (list.isError) return "workspace.git.actions.baseBranch.failedLoad";
  if (list.isPending) return "workspace.git.actions.baseBranch.loading";
  return "workspace.git.actions.baseBranch.empty";
}

const styles = StyleSheet.create((theme) => ({
  // The current-branch selector beside this one gives way first: a long branch name there must
  // not squeeze a short base such as "main" down to an ellipsis. A long base still stops short
  // of half the row.
  anchor: {
    flexShrink: 0,
    minWidth: 0,
    maxWidth: "45%",
  },
  tooltipText: {
    color: theme.colors.popoverForeground,
    fontSize: theme.fontSize.sm,
  },
}));
