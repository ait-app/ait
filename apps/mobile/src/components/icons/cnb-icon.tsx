import { SvgPathIcon, type SvgPathIconProps } from "./svg-path-icon";

// An original geometric mark: three bars around a hollow triangle. Drawn for
// this client, not derived from any vendor logo.
const CNB_ICON_PATH =
  "M12 2.8L20.8 19.2L16.29 16.5L12 8.51Z M20.8 19.2L3.2 19.2L7.71 16.5L16.29 16.5Z M3.2 19.2L12 2.8L12 8.51L7.71 16.5Z";

export function CnbIcon(props: SvgPathIconProps) {
  return <SvgPathIcon {...props} viewBox="0 0 24 24" path={CNB_ICON_PATH} />;
}
