import { CnbIcon } from "@/components/icons/cnb-icon";
import type { ClientForgeViewModule } from "@/git/client-forge-module";

export const cnbForgeView = {
  id: "cnb",
  icon: CnbIcon,
  // CNB's own design tokens: --brand-color-5 in its published light and dark
  // theme stylesheets.
  brandColor: {
    light: "#ff6200",
    dark: "#db5400",
  },
} satisfies ClientForgeViewModule;
