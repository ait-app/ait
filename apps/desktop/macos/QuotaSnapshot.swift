import Foundation

struct QuotaWindow: Codable {
  let id: String
  let label: String
  let usedPct: Double?
  let remainingPct: Double?
  let resetsAt: String?

  func remaining(at date: Date) -> Double? {
    if let reset = resetDate, reset <= date { return nil }
    guard let remaining = remainingPct ?? usedPct.map({ 100 - $0 }), remaining.isFinite else {
      return nil
    }
    return max(0, min(100, remaining))
  }

  var resetDate: Date? {
    guard let resetsAt else { return nil }
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = formatter.date(from: resetsAt) { return date }
    formatter.formatOptions = [.withInternetDateTime]
    return formatter.date(from: resetsAt)
  }
}

struct QuotaBalance: Codable {
  let id: String
  let label: String
  let remaining: Double?
  let unit: String
}

struct QuotaReport: Codable, Identifiable {
  let id: String
  let hostName: String
  let providerName: String
  let plan: String?
  let status: String
  let fetchedAt: String?
  let windows: [QuotaWindow]
  let balances: [QuotaBalance]
  var observedAt: Double?
}

struct QuotaSnapshot: Codable {
  let updatedAt: Double
  let pinnedId: String?
  let reports: [QuotaReport]
  let hostCount: Int
  var locale: String?
  var pinNotice: String?

  static let empty = QuotaSnapshot(updatedAt: 0, pinnedId: nil, reports: [], hostCount: 0)

  var selectedReports: [QuotaReport] {
    guard let pinnedId else { return reports.filter { $0.status == "available" } }
    guard let pinned = reports.first(where: { $0.id == pinnedId }) else { return [] }
    return [pinned] + reports.filter { $0.id != pinnedId && $0.status == "available" }
  }

  func isStale(at date: Date) -> Bool {
    date.timeIntervalSince1970 * 1000 - updatedAt >= 300_000
  }

  func emptyMessage(at date: Date) -> String {
    guard pinnedId != nil else { return "openQuota" }
    if updatedAt > 0 && isStale(at: date) { return "stale" }
    return pinNotice ?? "unavailable"
  }

  func expiry(of report: QuotaReport) -> Date {
    Date(timeIntervalSince1970: min(updatedAt, report.observedAt ?? updatedAt) / 1000 + 300)
  }

  static func fileURL() -> URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: WidgetConfig.appGroup)?
      .appendingPathComponent("quota.json")
  }

  static func load() -> QuotaSnapshot {
    guard let url = fileURL(), let data = try? Data(contentsOf: url), data.count <= 2_000_000,
      let snapshot = try? JSONDecoder().decode(QuotaSnapshot.self, from: data)
    else { return .empty }
    return snapshot
  }
}

struct QuotaWidgetStrings {
  let locale: Locale
  private let bundle: Bundle

  init(language: String?, resources: Bundle = .main) {
    let preferred = language.map { [$0] } ?? Locale.preferredLanguages
    let selected =
      Bundle.preferredLocalizations(from: resources.localizations, forPreferences: preferred).first
      ?? "en"
    locale = Locale(identifier: language ?? selected)
    bundle =
      resources.url(forResource: selected, withExtension: "lproj").flatMap(Bundle.init(url:))
      ?? resources
  }

  func text(_ key: String, _ values: String...) -> String {
    let format = bundle.localizedString(forKey: key, value: nil, table: nil)
    return values.isEmpty ? format : String(format: format, locale: locale, arguments: values)
  }

  func percent(_ value: Double) -> String {
    (value / 100).formatted(.percent.precision(.fractionLength(0)).locale(locale))
  }
}
