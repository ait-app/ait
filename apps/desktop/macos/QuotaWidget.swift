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

struct QuotaColumn: View {
  let report: QuotaReport
  let date: Date
  let stale: Bool
  let compact: Bool
  let strings: QuotaWidgetStrings

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 5) {
        Text(report.providerName).font(.headline).lineLimit(1)
        if let plan = report.plan {
          Text(plan).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
        }
      }
      Text(report.hostName).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
      if stale {
        Text("—").font(.largeTitle)
        Text(strings.text("stale")).font(.caption).foregroundStyle(.secondary)
      } else if report.status != "available" {
        Text(strings.text("unavailable")).font(.caption).foregroundStyle(.secondary)
      } else if let window = report.windows.first {
        if let remaining = window.remaining(at: date) {
          Text(strings.percent(remaining))
            .font(.system(size: compact ? 26 : 30, weight: .medium, design: .rounded))
            .monospacedDigit()
          Text(strings.text("sourceRemaining", window.label)).font(.caption2).foregroundStyle(
            .secondary
          ).lineLimit(1)
          ProgressView(value: remaining, total: 100).tint(remaining < 20 ? .orange : .green)
        } else {
          Text("—").font(.largeTitle)
          Text(strings.text("remainingUnknown")).font(.caption2).foregroundStyle(.secondary)
        }
        if let reset = window.resetDate, reset > date {
          Text(
            strings.text(
              "resetsAt",
              reset.formatted(
                .dateTime.month(.abbreviated).day().hour().minute().locale(strings.locale)))
          )
          .font(.caption2).foregroundStyle(.secondary).lineLimit(1)
        } else {
          Text(strings.text("waiting")).font(.caption2).foregroundStyle(.secondary)
        }
        if let secondary = report.windows.dropFirst().first,
          let remaining = secondary.remaining(at: date)
        {
          Text(strings.text("sourceAmount", secondary.label, strings.percent(remaining)))
            .font(.caption2).foregroundStyle(.secondary).lineLimit(1)
        }
      } else if let balance = report.balances.first {
        Text(balance.label).font(.caption)
        if let remaining = balance.remaining {
          Text(remaining, format: .number.precision(.fractionLength(0...2))).font(.title2)
          Text(
            balance.unit == "usd" || balance.unit == "cny"
              ? balance.unit.uppercased() : strings.text(balance.unit)
          ).font(.caption2).foregroundStyle(.secondary)
        } else {
          Text(strings.text("balanceUnknown")).font(.caption)
        }
      } else {
        Text(strings.text("noQuota")).font(.caption2).foregroundStyle(.secondary)
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }
}

struct QuotaWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: QuotaEntry

  var body: some View {
    let strings = QuotaWidgetStrings(language: entry.snapshot.locale)
    VStack(alignment: .leading, spacing: 6) {
      if family == .systemMedium {
        HStack {
          Label("AIT", systemImage: "command").font(.caption).fontWeight(.medium)
          Spacer()
          Text(strings.text("title")).font(.caption2).foregroundStyle(.secondary)
        }
      }
      let reports = Array(entry.snapshot.selectedReports.prefix(family == .systemSmall ? 1 : 2))
      if reports.isEmpty {
        Spacer()
        Text(strings.text(entry.snapshot.pinnedId == nil ? "openQuota" : "pinnedOffline"))
          .font(.headline)
        Text(strings.text("openPanel")).font(.caption).foregroundStyle(.secondary)
        Spacer()
      } else {
        HStack(alignment: .top, spacing: 16) {
          ForEach(reports) { report in
            QuotaColumn(
              report: report, date: entry.date,
              stale: entry.snapshot.expiry(of: report) <= entry.date,
              compact: family == .systemMedium, strings: strings)
          }
        }
      }
    }
    .padding(12)
    .environment(\.locale, strings.locale)
    .environment(
      \.layoutDirection,
      strings.locale.language.characterDirection == .rightToLeft ? .rightToLeft : .leftToRight
    )
    .containerBackground(.background, for: .widget)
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
