import Foundation

private struct GPUBackup: Codable {
    var target: String
    var previous: String?
}

public struct GPUStatus {
    public var target: String
    public var value: String?
    public var highPerformance: Bool
}

public enum GPU {
    private static let key = #"HKCU\Software\Microsoft\DirectX\UserGpuPreferences"#
    private static let high = "GpuPreference=2;"

    private static func regQuery(_ name: String) -> String? {
        #if os(Windows)
        let result = ProcessRunner.run(#"C:\Windows\System32\reg.exe"#, arguments: ["query", key, "/v", name])
        let pattern = #"REG_SZ\s+(.*)$"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.anchorsMatchLines]),
              let match = regex.firstMatch(in: result.stdout, range: NSRange(result.stdout.startIndex..., in: result.stdout)),
              match.numberOfRanges > 1,
              let range = Range(match.range(at: 1), in: result.stdout) else { return nil }
        return String(result.stdout[range]).trimmingCharacters(in: .whitespacesAndNewlines)
        #else
        return nil
        #endif
    }

    private static func regSet(_ name: String, value: String) {
        #if os(Windows)
        ProcessRunner.run(#"C:\Windows\System32\reg.exe"#, arguments: ["add", key, "/v", name, "/t", "REG_SZ", "/d", value, "/f"])
        #endif
    }

    private static func regDelete(_ name: String) {
        #if os(Windows)
        ProcessRunner.run(#"C:\Windows\System32\reg.exe"#, arguments: ["delete", key, "/v", name, "/f"])
        #endif
    }

    private static func targetPath(_ info: InstallInfo) -> String {
        let value = info.spotifyPath.appendingPathComponent("Spotify.exe").path
        #if os(Windows)
        return value.replacingOccurrences(of: "/", with: "\\")
        #else
        return value
        #endif
    }

    public static func status(_ info: InstallInfo) -> GPUStatus {
        let target = targetPath(info)
        let value = regQuery(target)
        return GPUStatus(target: target, value: value, highPerformance: value == high)
    }

    public static func setHighPerformance(_ info: InstallInfo, backupDir: URL) -> Bool {
        #if os(Windows)
        let target = targetPath(info)
        let previous = regQuery(target)
        try? FileManager.default.createDirectory(at: backupDir, withIntermediateDirectories: true)
        let backupURL = backupDir.appendingPathComponent("gpu.json")
        if !FileManager.default.fileExists(atPath: backupURL.path) {
            if let data = try? JSONEncoder().encode(GPUBackup(target: target, previous: previous)) {
                try? data.write(to: backupURL)
            }
        }
        regSet(target, value: high)
        return true
        #else
        return false
        #endif
    }

    public static func restore(backupDir: URL) -> Bool {
        #if os(Windows)
        let url = backupDir.appendingPathComponent("gpu.json")
        guard let data = try? Data(contentsOf: url),
              let backup = try? JSONDecoder().decode(GPUBackup.self, from: data) else { return false }
        if let previous = backup.previous { regSet(backup.target, value: previous) }
        else { regDelete(backup.target) }
        try? FileManager.default.removeItem(at: url)
        return true
        #else
        return false
        #endif
    }
}
