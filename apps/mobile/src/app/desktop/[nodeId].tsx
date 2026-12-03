import { useIsFocused } from "@react-navigation/native";
import { useLocalSearchParams } from "expo-router";
import { DesktopScreen } from "@/remote-desktop/screen";

export default function AccountDesktopRoute() {
  const { nodeId } = useLocalSearchParams<{ nodeId?: string }>();
  const focused = useIsFocused();
  return focused && typeof nodeId === "string" ? <DesktopScreen nodeId={nodeId} /> : null;
}
