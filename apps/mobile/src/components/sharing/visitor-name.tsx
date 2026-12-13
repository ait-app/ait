import { useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Text, type StyleProp, type ViewStyle } from "react-native";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { settingsStyles } from "@/styles/settings";
import { isNative } from "@/constants/platform";
import { showAlert } from "@/utils/show-alert";

// A display name is chosen by the visitor. Show the authenticated account on demand.
export function VisitorName({
  userId,
  name,
  children,
  style,
  asChild,
}: {
  userId?: string;
  name: string;
  children: ReactElement;
  style?: StyleProp<ViewStyle>;
  asChild?: boolean;
}) {
  const { t } = useTranslation();
  const [openFor, setOpenFor] = useState<string | null>(null);
  if (!userId) return children;
  const label = t("sharing.accountId", { id: userId });
  const title = t("sharing.accountTitle", { name });
  return (
    <Tooltip>
      <TooltipTrigger
        asChild={asChild}
        {...(style ? { style } : {})}
        onLongPress={() => {
          if (isNative) showAlert(title, label);
          else setOpenFor(userId);
        }}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent maxWidth={440}>
        <Text style={settingsStyles.rowTitle}>{label}</Text>
      </TooltipContent>
      {openFor === userId && (
        <AdaptiveModalSheet
          visible
          header={{ title }}
          desktopMaxWidth={440}
          snapPoints={["25%", "50%"]}
          onClose={() => setOpenFor(null)}
        >
          <Text selectable style={settingsStyles.rowHint}>
            {label}
          </Text>
        </AdaptiveModalSheet>
      )}
    </Tooltip>
  );
}
