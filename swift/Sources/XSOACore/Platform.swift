import Foundation

public enum PlatformKind: String {
    case windows
    case linux
    case macOS
}

public struct InstallInfo {
    public var kind: PlatformKind
    public var spotifyPath: URL
    public var xpuiPath: URL
    public var prefsPath: URL
    public var spicetifyConfig: URL
    public var spicetifyDir: URL
    public var spotifyVersion: String?
    public var spicetifyVersion: String?
    public var launchFlags: [String]
    public var patchKeys: [String]
}

public enum PlatformDetector {
    private static func env(_ key: String, _ environment: [String: String]) -> String? {
        environment[key]
    }

    private static func path(_ parts: [String], home: String) -> URL {
        var url = URL(fileURLWithPath: home)
        for part in parts { url = url.appendingPathComponent(part) }
        return url
    }

    private static func fileExists(_ url: URL) -> Bool {
        FileManager.default.fileExists(atPath: url.path)
    }

    private static func readText(_ url: URL) -> String? {
        try? String(contentsOf: url, encoding: .utf8)
    }

    private static func versionFromPrefs(_ url: URL) -> String? {
        guard let text = readText(url) else { return nil }
        let pattern = #"app\.last-launched-version\s*=\s*"([^"]+)""#
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              match.numberOfRanges > 1,
              let range = Range(match.range(at: 1), in: text) else { return nil }
        return String(text[range])
    }

    private static func spicetifyVersion(executable: URL?) -> String? {
        guard let exe = executable, fileExists(exe) else { return nil }
        let process = Process()
        process.executableURL = exe
        process.arguments = ["-v"]
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = Pipe()
        do {
            try process.run()
            process.waitUntilExit()
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return text.isEmpty ? nil : text
        } catch {
            return nil
        }
    }

#if os(Windows)
    private static let currentKind: PlatformKind = .windows
#elseif os(macOS)
    private static let currentKind: PlatformKind = .macOS
#else
    private static let currentKind: PlatformKind = .linux
#endif

    public static func detect(environment: [String: String] = ProcessInfo.processInfo.environment) -> InstallInfo {
        let home = env("USERPROFILE", environment)
            ?? env("HOME", environment)
            ?? NSHomeDirectory()
        let kind: PlatformKind
        #if os(Windows)
        kind = .windows
        #elseif os(macOS)
        kind = .macOS
        #else
        kind = .linux
        #endif

        let spicetifyDir: URL
        let configURL: URL
        let spicetifyExe: URL?
        if kind == .windows {
            let appData = env("APPDATA", environment) ?? path(["AppData", "Roaming"], home: home).path
            let local = env("LOCALAPPDATA", environment) ?? path(["AppData", "Local"], home: home).path
            spicetifyDir = URL(fileURLWithPath: appData).appendingPathComponent("spicetify")
            spicetifyExe = URL(fileURLWithPath: local)
                .appendingPathComponent("spicetify")
                .appendingPathComponent("spicetify.exe")
        } else {
            spicetifyDir = env("XDG_CONFIG_HOME", environment).map { URL(fileURLWithPath: $0).appendingPathComponent("spicetify") }
                ?? path([".config", "spicetify"], home: home)
            spicetifyExe = [
                path([".local", "bin", "spicetify"], home: home),
                URL(fileURLWithPath: "/usr/local/bin/spicetify"),
                URL(fileURLWithPath: "/usr/bin/spicetify"),
            ].first(where: fileExists)
        }
        configURL = spicetifyDir.appendingPathComponent("config-xpui.ini")
        let ini = INIDocument(text: readText(configURL) ?? "")
        let setting = ini.value(section: "Setting", key: "spotify_path") ?? ""
        let rawFlags = ini.value(section: "Setting", key: "spotify_launch_flags") ?? ""
        let flags = rawFlags.split(separator: "|").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }

        var candidates: [URL] = []
        if let override = env("XSOA_SPOTIFY_DIR", environment), !override.isEmpty {
            candidates.append(URL(fileURLWithPath: override))
        }
        if !setting.isEmpty { candidates.append(URL(fileURLWithPath: setting)) }
        if kind == .windows {
            candidates.append(URL(fileURLWithPath: env("APPDATA", environment) ?? "").appendingPathComponent("Spotify"))
            candidates.append(URL(fileURLWithPath: env("LOCALAPPDATA", environment) ?? "").appendingPathComponent("Spotify"))
        } else {
            candidates += [
                URL(fileURLWithPath: "/usr/share/spotify"),
                URL(fileURLWithPath: "/opt/spotify"),
                URL(fileURLWithPath: "/usr/lib/spotify"),
                path([".local", "share", "spotify"], home: home),
                URL(fileURLWithPath: "/Applications/Spotify.app/Contents/Resources"),
            ]
        }

        let spotifyPath = candidates.first { fileExists($0.appendingPathComponent("Apps/xpui/index.html")) }
            ?? candidates.first(where: fileExists)
            ?? (setting.isEmpty ? URL(fileURLWithPath: "") : URL(fileURLWithPath: setting))

        let xpui = spotifyPath.appendingPathComponent("Apps/xpui")
        var prefsURL: URL
        if let configured = ini.value(section: "Setting", key: "prefs_path"), !configured.isEmpty {
            prefsURL = URL(fileURLWithPath: configured)
        } else if kind == .windows {
            prefsURL = spotifyPath.appendingPathComponent("prefs")
        } else {
            let configHome = env("XDG_CONFIG_HOME", environment).map { URL(fileURLWithPath: $0) }
                ?? path([".config"], home: home)
            prefsURL = configHome.appendingPathComponent("spotify/prefs")
        }

        return InstallInfo(
            kind: kind,
            spotifyPath: spotifyPath,
            xpuiPath: xpui,
            prefsPath: prefsURL,
            spicetifyConfig: configURL,
            spicetifyDir: spicetifyDir,
            spotifyVersion: versionFromPrefs(prefsURL),
            spicetifyVersion: spicetifyVersion(executable: spicetifyExe),
            launchFlags: flags,
            patchKeys: ini.sections.first(where: { $0.name == "Patch" })?.order ?? []
        )
    }
}
