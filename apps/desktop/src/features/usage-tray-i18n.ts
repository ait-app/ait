import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

const dictionary = z.record(z.string(), z.string());
const catalogs = z
  .record(z.string(), z.object({ copy: dictionary, nativeText: dictionary }))
  .parse(
    JSON.parse(readFileSync(path.resolve(__dirname, "../../dist/quota-locales.json"), "utf8")),
  );

export const QuotaLocaleSchema = z.enum(Object.keys(catalogs));

export function quotaCopy(locale: string): Record<string, string> {
  return catalogs[locale].copy;
}

export function quotaSystemLocale(languages: readonly string[]): string {
  for (const language of languages) {
    const locale = new Intl.Locale(language);
    if (Object.hasOwn(catalogs, locale.baseName)) return locale.baseName;
    if (Object.hasOwn(catalogs, locale.language)) return locale.language;
    if (locale.language === "zh" && locale.maximize().script === "Hans") return "zh-CN";
    if (locale.language === "pt" && locale.maximize().region === "BR") return "pt-BR";
  }
  return "en";
}

export function quotaNativeText(label: string, locale: string): string {
  const labels = catalogs[locale].nativeText;
  return Object.hasOwn(labels, label) ? labels[label] : label;
}

function periodLabel(locale: string, amount: number, unit: string): string {
  return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(amount);
}

export function quotaWindowLabel(
  providerId: string,
  window: { id: string; label: string; shortLabel?: string },
  locale: string,
): string {
  if (providerId === "claude") {
    if (window.id === "five_hour" && window.label === "Session")
      return periodLabel(locale, 5, "hour");
    if (window.id === "weekly" && window.label === "Weekly") return periodLabel(locale, 1, "week");
    if (window.id.startsWith("weekly_") && window.label.startsWith("Weekly · ")) {
      return periodLabel(locale, 1, "week") + window.label.slice("Weekly".length);
    }
  }
  if (providerId === "antigravity") {
    if (window.shortLabel === "wk" && window.label.endsWith(" · Weekly")) {
      return window.label.slice(0, -"Weekly".length) + periodLabel(locale, 1, "week");
    }
    if (window.shortLabel === "5h" && window.label.endsWith(" · 5 hours")) {
      return window.label.slice(0, -"5 hours".length) + periodLabel(locale, 5, "hour");
    }
  }
  const match = /^(.*):(primary|secondary)$/.exec(window.id);
  if (providerId !== "codex" || !match) return quotaNativeText(window.label, locale);
  const [, bucket, period] = match;
  if (window.label !== `${bucket} ${period === "primary" ? "Primary" : "Secondary"}`)
    return window.label;
  const duration = /^(\d{1,9})([dhm])$/.exec(window.shortLabel ?? "");
  const copy = quotaCopy(locale);
  const label = duration
    ? periodLabel(locale, Number(duration[1]), { d: "day", h: "hour", m: "minute" }[duration[2]]!)
    : period === "primary"
      ? copy.primaryWindow
      : copy.secondaryWindow;
  return bucket === "codex" ? label : `${bucket} · ${label}`;
}
