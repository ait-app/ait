import { useIsFocused } from "@react-navigation/native";
import { useHostRouteServerId } from "@/navigation/host-route-context";
import { DesktopScreen } from "@/remote-desktop/screen";

export default function HostDesktopRoute() {
  const serverId = useHostRouteServerId();
  const focused = useIsFocused();
  return focused && serverId ? <DesktopScreen key={serverId} serverId={serverId} /> : null;
}
