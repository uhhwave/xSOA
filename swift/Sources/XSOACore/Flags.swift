import Foundation

public struct FlagResult {
    public var added: [String]
    public var removed: [String]
    public var total: Int
    public var flags: [String]
}

private struct FlagBackup: Codable {
    var original: String
}

public enum Flags {
    public static let safe: [String] = [
        "--disable-crash-reporting",
        "--disable-update-restarts",
        "--ignore-gpu-blocklist",
        "--enable-gpu-rasterization",
        "--enable-zero-copy",
        "--force_high_performance_gpu",
        "--enable-accelerated-video-decode",
        "--enable-accelerated-2d-canvas",
        "--disable-smooth-scrolling",
        "--disable-logging",
        "--log-level=3",
        "--disk-cache-size=536870912",
        "--js-flags=--expose-gc",
        "--disable-domain-reliability",
        "--no-pings",
        "--remote-debugging-port=8088",
    ]

    public static let retired: [String] = [
        "--disable-renderer-backgrounding",
        "--disable-backgrounding-occluded-windows",
        "--disable-background-timer-throttling",
    ]

    private static func parse(_ value: String) -> [String] {
        value.split(separator: "|").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    private static func replaceLine(_ raw: String, with flags: [String]) -> String {
        let pattern = #"^(\s*spotify_launch_flags\s*=\s*)(.*)$"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive, .anchorsMatchLines]) else {
            return raw
        }
        let range = NSRange(raw.startIndex..., in: raw)
        let template = "$1" + flags.joined(separator: "|")
        return regex.stringByReplacingMatches(in: raw, range: range, withTemplate: template)
    }

    private static func flagLine(_ raw: String) -> String? {
        let pattern = #"^\s*spotify_launch_flags\s*=\s*(.*)$"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive, .anchorsMatchLines]),
              let match = regex.firstMatch(in: raw, range: NSRange(raw.startIndex..., in: raw)),
              match.numberOfRanges > 1,
              let range = Range(match.range(at: 1), in: raw) else { return nil }
        return String(raw[range])
    }

    public static func apply(configURL: URL, backupDir: URL) throws -> FlagResult {
        let raw = try String(contentsOf: configURL, encoding: .utf8)
        let current = parse(flagLine(raw) ?? "")
        var next = current.filter { !retired.contains($0) }
        var added: [String] = []
        for flag in safe where !next.contains(flag) {
            next.append(flag)
            added.append(flag)
        }
        let removed = current.filter { retired.contains($0) }

        try FileManager.default.createDirectory(at: backupDir, withIntermediateDirectories: true)
        let backupURL = backupDir.appendingPathComponent("flags.json")
        if !FileManager.default.fileExists(atPath: backupURL.path) {
            let data = try JSONEncoder().encode(FlagBackup(original: flagLine(raw) ?? ""))
            try data.write(to: backupURL)
        }
        try replaceLine(raw, with: next).write(to: configURL, atomically: true, encoding: .utf8)
        return FlagResult(added: added, removed: removed, total: next.count, flags: next)
    }

    public static func restore(configURL: URL, backupDir: URL) -> Bool {
        let backupURL = backupDir.appendingPathComponent("flags.json")
        guard let data = try? Data(contentsOf: backupURL),
              let backup = try? JSONDecoder().decode(FlagBackup.self, from: data),
              let raw = try? String(contentsOf: configURL, encoding: .utf8) else { return false }
        try? replaceLine(raw, with: parse(backup.original)).write(to: configURL, atomically: true, encoding: .utf8)
        try? FileManager.default.removeItem(at: backupURL)
        return true
    }
}
