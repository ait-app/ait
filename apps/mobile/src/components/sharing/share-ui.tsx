import { useRef, useState, type ReactNode } from "react";
import { View, Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { ComboboxTrigger } from "@/components/ui/combobox-trigger";
import { Combobox } from "@/components/ui/combobox";

export function PermissionBadge({ permission }: { permission: string }) {
  const { t } = useTranslation();
  const known =
    permission === "read" ||
    permission === "write" ||
    permission === "read_write" ||
    permission === "operate";
  if (!known) return null;
  const tone =
    permission === "write" ? ui.warning : permission === "read_write" ? ui.positive : ui.muted;
  return (
    <Text accessibilityLabel={t(`sharing.role.${permission}`)} style={[ui.badge, tone]}>
      {t(`sharing.permission.${permission}`)}
    </Text>
  );
}

export function ShareField<T extends string>({
  label,
  value,
  options,
  onChange,
  compact = false,
  disabled = false,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<View>(null);
  const selected = options.find((item) => item.value === value);
  return (
    <View style={compact ? ui.compact : ui.field}>
      {!compact && <Text style={ui.meta}>{label}</Text>}
      <ComboboxTrigger
        ref={anchorRef}
        style={[ui.select, compact && ui.inline]}
        disabled={disabled || options.length === 0}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityValue={{ text: selected?.label }}
        onPress={() => setOpen(true)}
      >
        <Text numberOfLines={1} style={[ui.text, compact ? ui.meta : ui.fill]}>
          {selected?.label ?? "—"}
        </Text>
      </ComboboxTrigger>
      <Combobox
        options={options.map((item) => ({ id: item.value, label: item.label }))}
        value={value}
        anchorRef={anchorRef}
        open={open && !disabled}
        onOpenChange={setOpen}
        desktopMinWidth={190}
        onSelect={(id) => {
          setOpen(false);
          const item = options.find((option) => option.value === id);
          if (item) onChange(item.value);
        }}
      />
    </View>
  );
}

export function SectionHeading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <View style={ui.sectionHeading}>
      <Text style={[ui.heading, ui.fill]}>{title}</Text>
      {children}
    </View>
  );
}

export const ui = StyleSheet.create((theme) => ({
  fill: { flex: 1, minWidth: 0 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  line: { borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  group: { borderColor: theme.colors.border, borderWidth: 1, borderRadius: 12, overflow: "hidden" },
  panel: { backgroundColor: theme.colors.surface1 },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.base, lineHeight: 20 },
  heading: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.semibold,
    fontSize: theme.fontSize.base,
    lineHeight: 20,
  },
  sectionHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 24,
    marginBottom: 6,
  },
  meta: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted, lineHeight: 18 },
  muted: { color: theme.colors.foregroundMuted },
  badge: {
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    paddingHorizontal: 7,
    paddingVertical: 1,
  },
  positive: { color: theme.colors.accentBright, borderColor: theme.colors.accent },
  warning: { color: theme.colors.statusWarning, borderColor: theme.colors.statusWarning },
  danger: { color: theme.colors.statusDanger, borderColor: theme.colors.statusDanger },
  primary: {
    backgroundColor: theme.colors.foreground,
    borderColor: theme.colors.foreground,
    borderRadius: 8,
    minHeight: 32,
  },
  primaryText: {
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.surface0,
    fontSize: 13,
  },
  compose: {
    padding: 11,
    gap: 10,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
  },
  input: {
    backgroundColor: "transparent",
    borderWidth: 0,
    minHeight: 46,
    maxHeight: 148,
    paddingHorizontal: 4,
    paddingVertical: 3,
    fontSize: 14,
    color: theme.colors.foreground,
    textAlignVertical: "top",
  },
  send: {
    height: 36,
    width: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.foreground,
  },
  action: {
    paddingHorizontal: 10,
    minHeight: 28,
    height: 28,
    borderRadius: 8,
    borderColor: theme.colors.borderAccent,
  },
  actionText: { fontSize: theme.fontSize.sm, color: theme.colors.foreground },
  field: { flexGrow: 1, flexBasis: 116, minWidth: 0, gap: 4 },
  compact: { flexShrink: 1 },
  select: {
    minHeight: 32,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface2,
    paddingHorizontal: 8,
    justifyContent: "center",
  },
  inline: { backgroundColor: "transparent", borderWidth: 0, paddingHorizontal: 0 },
  section: { marginTop: 22 },
  inset: { paddingHorizontal: 12 },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 56,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
}));
