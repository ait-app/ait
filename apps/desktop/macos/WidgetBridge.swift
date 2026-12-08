import Foundation
import WidgetKit

@main
struct WidgetBridge {
  static func main() throws {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard data.count <= 2_000_000 else { throw CocoaError(.fileReadTooLarge) }
    _ = try JSONDecoder().decode(QuotaSnapshot.self, from: data)
    guard let file = QuotaSnapshot.fileURL() else { throw CocoaError(.fileWriteNoPermission) }
    try FileManager.default.createDirectory(
      at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try data.write(to: file, options: .atomic)
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    WidgetCenter.shared.reloadTimelines(ofKind: "AitQuota")
  }
}
