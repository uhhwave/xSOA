import Foundation

private struct PrefsBackup: Codable {
    var path: String
    var original: String
}

public struct PrefsStatus {
    public var path: String
    public var hardwareAcceleration: String
    public var running: Bool
}

public enum Prefs {
    public static func read(_ info: InstallInfo) -> (raw: String?, values: [String: String]) {
        guard let raw = try? String(contentsOf: info.prefsPath, encoding: .utf8) else { return (nil, [:]) }
        var values: [String: String] = [:]
        for line in raw.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = String(line).trimmingCharacters(in: .whitespacesAndNewlines)
            guard let idx = trimmed.firstIndex(of: "="), idx != trimmed.startIndex else { continue }
            values[String(trimmed[trimmed.startIndex..<idx]).trimmingCharacters(in: .whitespaces)] =
                String(trimmed[trimmed.index(after: idx)...]).trimmingCharacters(in: .whitespaces)
        }
        return (raw, values)
    }

    public static func status(_ info: InstallInfo) -> PrefsStatus {
        let values = read(info).values
        return PrefsStatus(
            path: info.prefsPath.path,
            hardwareAcceleration: values["ui.hardware_acceleration"] ?? "(default: true)",
            running: ProcessRunner.isSpotifyRunning()
        )
    }

    private static func setLine(_ raw: String, key: String, value: String) -> String {
        let pattern = "^(\\s*\(NSRegularExpression.escapedPattern(for: key))\\s*=)(.*)$"
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.anchorsMatchLines]) else { return raw }
        let range = NSRange(raw.startIndex..., in: raw)
        if regex.firstMatch(in: raw, range: range) != nil {
            return regex.stringByReplacingMatches(in: raw, range: range, withTemplate: "$1" + value)
        }
        return raw.trimmingCharacters(in: .whitespacesAndNewlines) + "\n\(key)=\(value)\n"
    }

    public static func setHardwareAcceleration(_ info: InstallInfo, backupDir: URL) -> Bool {
        guard let original = read(info).raw else { return false }
        if ProcessRunner.isSpotifyRunning() { return false }
        let raw = original
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let next = setLine(raw, key: "ui.hardware_acceleration", value: "true")
        if next == raw { return true }
        try? FileManager.default.createDirectory(at: backupDir, withIntermediateDirectories: true)
        let backupURL = backupDir.appendingPathComponent("prefs.json")
        if !FileManager.default.fileExists(atPath: backupURL.path) {
            let backup = PrefsBackup(path: info.prefsPath.path, original: raw)
            if let data = try? JSONEncoder().encode(backup) { try? data.write(to: backupURL) }
        }
        try? next.write(to: info.prefsPath, atomically: true, encoding: .utf8)
        return true
    }

    public static func restore(backupDir: URL) -> Bool {
        let url = backupDir.appendingPathComponent("prefs.json")
        guard let data = try? Data(contentsOf: url),
              let backup = try? JSONDecoder().decode(PrefsBackup.self, from: data) else { return false }
        if ProcessRunner.isSpotifyRunning() { return false }
        try? backup.original.write(to: URL(fileURLWithPath: backup.path), atomically: true, encoding: .utf8)
        try? FileManager.default.removeItem(at: url)
        return true
    }
}
