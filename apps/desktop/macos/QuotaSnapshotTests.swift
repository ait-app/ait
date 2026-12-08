import Foundation

@main
struct QuotaSnapshotTests {
  static func main() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let window = QuotaWindow(
      id: "primary", label: "5h", usedPct: 26, remainingPct: nil, resetsAt: nil)
    precondition(window.remaining(at: now) == 74)
    let expired = QuotaWindow(
      id: "primary", label: "5h", usedPct: 26, remainingPct: 74,
      resetsAt: "2020-01-01T00:00:00.000Z")
    precondition(expired.remaining(at: now) == nil)
    let unknown = QuotaWindow(
      id: "primary", label: "5h", usedPct: nil, remainingPct: nil, resetsAt: nil)
    precondition(unknown.remaining(at: now) == nil)
    let report = QuotaReport(
      id: "mac/codex", hostName: "Mac", providerName: "Codex", plan: "Pro", status: "available",
      fetchedAt: nil, windows: [window], balances: [])
    let snapshot = QuotaSnapshot(
      updatedAt: now.timeIntervalSince1970 * 1000, pinnedId: report.id, reports: [report],
      hostCount: 1)
    precondition(!snapshot.isStale(at: now))
    precondition(snapshot.isStale(at: now.addingTimeInterval(300)))
    precondition(snapshot.selectedReports.count == 1)
    var offline = QuotaSnapshot(
      updatedAt: snapshot.updatedAt, pinnedId: "offline", reports: [report], hostCount: 1)
    precondition(offline.selectedReports.isEmpty)
    precondition(offline.emptyMessage(at: now) == "unavailable")
    offline.pinNotice = "timeout"
    precondition(offline.emptyMessage(at: now) == "timeout")
    offline.pinNotice = "pinnedOffline"
    precondition(offline.emptyMessage(at: now) == "pinnedOffline")
    precondition(offline.emptyMessage(at: now.addingTimeInterval(300)) == "stale")
    let restored = try JSONDecoder().decode(
      QuotaSnapshot.self, from: JSONEncoder().encode(snapshot))
    precondition(restored.selectedReports.first?.windows.first?.remaining(at: now) == 74)
    precondition(restored.locale == nil)
    if let bundlePath = CommandLine.arguments.dropFirst().first {
      guard let resources = Bundle(path: bundlePath) else { fatalError("Missing widget bundle") }
      for language in ["ar", "en", "es", "fr", "ja", "ko", "pt-BR", "ru", "zh-CN"] {
        let strings = QuotaWidgetStrings(language: language, resources: resources)
        let label = strings.text("sourceAmount", "5h", strings.percent(74))
        precondition(label.contains("5h") && label.contains(strings.percent(74)))
        precondition(strings.text("widgetName") != "widgetName")
      }
      let chinese = QuotaWidgetStrings(language: "zh-CN", resources: resources)
      precondition(chinese.text("title") == "套餐剩余额度")
      precondition(chinese.text("sourceAmount", "5h", "74%") == "5h · 剩余 74%")
      let french = QuotaWidgetStrings(language: "fr", resources: resources)
      precondition(french.text("title") == "Quota restant du forfait")
    }
    print("QuotaSnapshot checks passed")
  }
}
