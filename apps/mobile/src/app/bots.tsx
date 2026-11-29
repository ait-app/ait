import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { BotsScreen } from "@/screens/bots-screen";

export default function BotsRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <BotsScreen />
    </HostRouteBootstrapBoundary>
  );
}
