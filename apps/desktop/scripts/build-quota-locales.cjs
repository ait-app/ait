const fs = require("node:fs");
const path = require("node:path");
const { LANGUAGE_OPTIONS } = require("../../mobile/src/i18n/locales.ts");
const resourceDirectory = path.resolve(__dirname, "../../mobile/src/i18n/resources");

function readQuotaLocales() {
  const locales = LANGUAGE_OPTIONS.map(({ value }) => value).filter(
    (locale) => locale !== "system",
  );
  const english = require(path.join(resourceDirectory, "en/provider-usage.ts")).providerUsage
    .nativeText;
  return Object.fromEntries(
    locales.map((locale) => {
      const { quotaTray: copy } = require(path.join(resourceDirectory, locale, "quota-tray.ts"));
      const { providerUsage } = require(path.join(resourceDirectory, locale, "provider-usage.ts"));
      const nativeText = Object.fromEntries(
        Object.entries(english).map(([key, label]) => [label, providerUsage.nativeText[key]]),
      );
      const { desktop } = require(path.join(resourceDirectory, locale, "desktop.ts"));
      return [locale, { copy: { ...copy, saveFailed: desktop.settings.saveFailed }, nativeText }];
    }),
  );
}

function writeWidgetLocalizations(destination) {
  const catalogs = readQuotaLocales();
  for (const [locale, { copy }] of Object.entries(catalogs)) {
    const folder = path.join(destination, `${locale}.lproj`);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
      path.join(folder, "Localizable.strings"),
      Object.entries(copy)
        .map(([key, value]) => {
          const placeholders = [...catalogs.en.copy[key].matchAll(/\{\{(\w+)\}\}/g)].map(
            (match) => match[1],
          );
          const format = value
            .replaceAll("%", "%%")
            .replace(/\{\{(\w+)\}\}/g, (_, name) => `%${placeholders.indexOf(name) + 1}$@`);
          return `${JSON.stringify(key)} = ${JSON.stringify(format)};`;
        })
        .join("\n") + "\n",
    );
    fs.writeFileSync(
      path.join(folder, "InfoPlist.strings"),
      `"CFBundleDisplayName" = ${JSON.stringify(copy.widgetName)};\n`,
    );
  }
}

module.exports = { readQuotaLocales, writeWidgetLocalizations };

if (require.main === module) {
  const destination = path.resolve(__dirname, "../dist/quota-locales.json");
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, JSON.stringify(readQuotaLocales()));
}
