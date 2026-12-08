import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { DropdownMenuSeparator, useDropdownMenuClose } from "@/components/ui/dropdown-menu";
import { HostMonitorSidebar } from "@/host-monitor/sidebar-item";
import { useMonitorSelection } from "@/host-monitor/queries";
import { UsageSidebarItem } from "@/usage/sidebar-item";

/**
 * The top of the desktop account menu: the pinned usage meters and the host monitor that the
 * footer used to stack. Each part draws only when it has something to show.
 */
export function SidebarMenuStatus({ hasUsage }: { hasUsage: boolean }) {
  const close = useDropdownMenuClose();
  const hasHost = useMonitorSelection().host !== null;
  if (!hasUsage && !hasHost) return null;
  return (
    <>
      {hasUsage || hasHost ? (
        <View style={styles.menuStatus} testID="sidebar-account-menu-status">
          <UsageSidebarItem onBeforeNavigate={close} />
          {/* Mounted only while the menu is open, so it polls only while it can be seen. */}
          <HostMonitorSidebar active />
        </View>
      ) : null}
      <DropdownMenuSeparator />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  menuStatus: {
    gap: theme.spacing[1],
    paddingBottom: theme.spacing[1],
  },
}));
