import SwiftUI
import WidgetKit

struct QuotaEntry: TimelineEntry {
  let date: Date
  let snapshot: QuotaSnapshot
}

struct QuotaTimeline: TimelineProvider {
  func placeholder(in context: Context) -> QuotaEntry {
    QuotaEntry(date: Date(), snapshot: .empty)
  }

  func getSnapshot(in context: Context, completion: @escaping (QuotaEntry) -> Void) {
    completion(QuotaEntry(date: Date(), snapshot: .load()))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<QuotaEntry>) -> Void) {
    let now = Date()
    let snapshot = QuotaSnapshot.load()
    var dates = [now]
    let expires = Date(timeIntervalSince1970: snapshot.updatedAt / 1000 + 300)
    if expires > now { dates.append(expires) }
    for report in snapshot.selectedReports.prefix(2) {
      let expires = snapshot.expiry(of: report)
      if expires > now { dates.append(expires) }
      for window in report.windows {
        if let reset = window.resetDate, reset > now, reset < expires { dates.append(reset) }
      }
    }
    let entries = Array(Set(dates)).sorted().map { QuotaEntry(date: $0, snapshot: snapshot) }
    completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(300))))
  }
}

// The menu-bar renderer in usage-popover.ts uses the same sRGB palette.
private struct QuotaPalette {
  let scheme: ColorScheme
  var foreground: Color { color(light: 0x252628, dark: 0xeff0f2) }
  var secondary: Color { color(light: 0x72767d, dark: 0xa4a7af) }
  var background: Color { color(light: 0xfafafa, dark: 0x26272b) }
  var track: Color { color(light: 0xeeeff1, dark: 0x34353b) }
  var green: Color { color(light: 0x368463, dark: 0x76c9a3) }
  var warning: Color { color(light: 0xb36721, dark: 0xe9b47d) }

  private func color(light: UInt32, dark: UInt32) -> Color {
    let rgb = scheme == .dark ? dark : light
    return Color(
      .sRGB, red: Double((rgb >> 16) & 0xff) / 255, green: Double((rgb >> 8) & 0xff) / 255,
      blue: Double(rgb & 0xff) / 255)
  }
}

private struct QuotaMeterStyle: ProgressViewStyle {
  let palette: QuotaPalette

  func makeBody(configuration: Configuration) -> some View {
    let fraction = configuration.fractionCompleted ?? 0
    GeometryReader { geometry in
      Rectangle()
        .fill(fraction < 0.2 ? palette.warning : palette.green)
        .frame(width: geometry.size.width * fraction)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .background(palette.track)
    .clipShape(Capsule())
    .frame(height: 5)
  }
}

private struct QuotaColumn: View {
  let report: QuotaReport
  let date: Date
  let stale: Bool
  let compact: Bool
  let strings: QuotaWidgetStrings
  let palette: QuotaPalette

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 5) {
        Text(report.providerName).font(.headline).lineLimit(1)
        if let plan = report.plan {
          Text(plan).font(.caption2).foregroundStyle(palette.secondary).lineLimit(1)
        }
      }
      Text(report.hostName).font(.caption2).foregroundStyle(palette.secondary).lineLimit(1)
      if stale {
        Text("—").font(.largeTitle)
        Text(strings.text("stale")).font(.caption).foregroundStyle(palette.secondary)
      } else if report.status != "available" {
        Text(strings.text("unavailable")).font(.caption).foregroundStyle(palette.secondary)
      } else if let window = report.windows.first {
        if let remaining = window.remaining(at: date) {
          Text(strings.percent(remaining))
            .font(.system(size: compact ? 26 : 30, weight: .medium, design: .rounded))
            .monospacedDigit()
          Text(strings.text("sourceRemaining", window.label)).font(.caption2).foregroundStyle(
            palette.secondary
          ).lineLimit(1)
          ProgressView(value: remaining, total: 100)
            .progressViewStyle(QuotaMeterStyle(palette: palette))
            .accessibilityLabel(strings.text("sourceRemaining", window.label))
            .accessibilityValue(strings.percent(remaining))
        } else {
          Text("—").font(.largeTitle)
          Text(strings.text("remainingUnknown")).font(.caption2).foregroundStyle(palette.secondary)
        }
        if let reset = window.resetDate, reset > date {
          Text(
            strings.text(
              "resetsAt",
              reset.formatted(
                .dateTime.month(.abbreviated).day().hour().minute().locale(strings.locale)))
          )
          .font(.caption2).foregroundStyle(palette.secondary).lineLimit(1)
        } else {
          Text(strings.text("waiting")).font(.caption2).foregroundStyle(palette.secondary)
        }
        if let secondary = report.windows.dropFirst().first,
          let remaining = secondary.remaining(at: date)
        {
          Text(strings.text("sourceAmount", secondary.label, strings.percent(remaining)))
            .font(.caption2).foregroundStyle(palette.secondary).lineLimit(1)
        }
      } else if let balance = report.balances.first {
        Text(balance.label).font(.caption)
        if let remaining = balance.remaining {
          Text(remaining, format: .number.precision(.fractionLength(0...2))).font(.title2)
          Text(
            balance.unit == "usd" || balance.unit == "cny"
              ? balance.unit.uppercased() : strings.text(balance.unit)
          ).font(.caption2).foregroundStyle(palette.secondary)
        } else {
          Text(strings.text("balanceUnknown")).font(.caption)
        }
      } else {
        Text(strings.text("noQuota")).font(.caption2).foregroundStyle(palette.secondary)
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }
}

struct QuotaWidgetView: View {
  @Environment(\.widgetFamily) private var family
  @Environment(\.colorScheme) private var colorScheme
  let entry: QuotaEntry

  var body: some View {
    let palette = QuotaPalette(scheme: colorScheme)
    let strings = QuotaWidgetStrings(language: entry.snapshot.locale)
    VStack(alignment: .leading, spacing: 6) {
      if family == .systemMedium {
        HStack {
          Label("AIT", systemImage: "command").font(.caption).fontWeight(.medium)
          Spacer()
          Text(strings.text("title")).font(.caption2).foregroundStyle(palette.secondary)
        }
      }
      let reports = Array(entry.snapshot.selectedReports.prefix(family == .systemSmall ? 1 : 2))
      if reports.isEmpty {
        Spacer()
        Text(strings.text(entry.snapshot.pinnedId == nil ? "openQuota" : "pinnedOffline"))
          .font(.headline)
        Text(strings.text("openPanel")).font(.caption).foregroundStyle(palette.secondary)
        Spacer()
      } else {
        HStack(alignment: .top, spacing: 16) {
          ForEach(reports) { report in
            QuotaColumn(
              report: report, date: entry.date,
              stale: entry.snapshot.expiry(of: report) <= entry.date,
              compact: family == .systemMedium, strings: strings, palette: palette)
          }
        }
      }
    }
    .padding(12)
    .foregroundStyle(palette.foreground)
    .environment(\.locale, strings.locale)
    .environment(
      \.layoutDirection,
      strings.locale.language.characterDirection == .rightToLeft ? .rightToLeft : .leftToRight
    )
    .containerBackground(for: .widget) { palette.background }
    .widgetURL(URL(string: "ait://usage"))
  }
}

@main
struct AitQuotaWidget: Widget {
  let kind = "AitQuota"
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: QuotaTimeline()) { entry in
      QuotaWidgetView(entry: entry)
    }
    .configurationDisplayName("widgetName")
    .description("widgetDescription")
    .supportedFamilies([.systemSmall, .systemMedium])
    .contentMarginsDisabled()
  }
}
