import Foundation
import XSOACore
#if os(Windows)
import WinSDK
#endif

private enum Paint {
    static let enabled: Bool = {
        if ProcessInfo.processInfo.environment["NO_COLOR"] != nil { return false }
        if ProcessInfo.processInfo.environment["TERM"] == "dumb" { return false }
        #if os(Windows)
        var mode: DWORD = 0
        let handle = GetStdHandle(STD_OUTPUT_HANDLE)
        if GetConsoleMode(handle, &mode) {
            mode |= DWORD(ENABLE_VIRTUAL_TERMINAL_PROCESSING)
            _ = SetConsoleMode(handle, mode)
        }
        #endif
        return true
    }()

    private static let reset = "\u{1b}[0m"
    private static let bold = "\u{1b}[1m"
    private static let dim = "\u{1b}[2m"

    static func title(_ text: String) -> String { wrap(text, bold + "\u{1b}[35m") }
    static func head(_ text: String) -> String { wrap(text, bold + "\u{1b}[36m") }
    static func ok(_ text: String) -> String { wrap(text, "\u{1b}[32m") }
    static func warn(_ text: String) -> String { wrap(text, "\u{1b}[33m") }
    static func bad(_ text: String) -> String { wrap(text, "\u{1b}[31m") }
    static func value(_ text: String) -> String { wrap(text, "\u{1b}[36m") }
    static func label(_ text: String) -> String { wrap(text, dim) }

    private static func wrap(_ text: String, _ code: String) -> String {
        enabled ? code + text + reset : text
    }
}

@main
struct XSOACommand {
    static func main() {
        _ = Paint.enabled
        do {
            try run(Array(CommandLine.arguments.dropFirst()))
        } catch {
            FileHandle.standardError.write(Data("xsoa: \(error.localizedDescription)\n".utf8))
        }
    }

    private static func projectRoot() -> URL {
        let fm = FileManager.default
        if let home = ProcessInfo.processInfo.environment["XSOA_HOME"], !home.isEmpty {
            return URL(fileURLWithPath: home).standardizedFileURL
        }
        let exe = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL
        var dir = exe.deletingLastPathComponent()
        for _ in 0..<8 {
            if fm.fileExists(atPath: dir.appendingPathComponent(".git").path)
                || fm.fileExists(atPath: dir.appendingPathComponent("src/runtime").path) {
                return dir
            }
            let parent = dir.deletingLastPathComponent()
            if parent.path == dir.path { break }
            dir = parent
        }
        // Installed layout: state lives next to the executable.
        return exe.deletingLastPathComponent()
    }

    private static func stateDir() -> URL {
        if let override = ProcessInfo.processInfo.environment["XSOA_STATE"], !override.isEmpty {
            return URL(fileURLWithPath: override).standardizedFileURL
        }
        #if os(Windows)
        let base = ProcessInfo.processInfo.environment["LOCALAPPDATA"]
            ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("AppData/Local").path
        return URL(fileURLWithPath: base).appendingPathComponent("xSOA/.xsoa-backup")
        #else
        let base = ProcessInfo.processInfo.environment["XDG_DATA_HOME"]
            ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent(".local/share").path
        return URL(fileURLWithPath: base).appendingPathComponent("xsoa/state")
        #endif
    }

    private static func backupDir() -> URL {
        let target = stateDir()
        let fm = FileManager.default
        let stateFile = target.appendingPathComponent("state.json")
        if !fm.fileExists(atPath: stateFile.path) {
            let legacy = projectRoot().appendingPathComponent(".xsoa-backup/state.json")
            if fm.fileExists(atPath: legacy.path) {
                try? fm.createDirectory(at: target, withIntermediateDirectories: true)
                if let items = try? fm.contentsOfDirectory(at: legacy.deletingLastPathComponent(), includingPropertiesForKeys: nil) {
                    for item in items where item.lastPathComponent != "trimmer.json" {
                        let dest = target.appendingPathComponent(item.lastPathComponent)
                        if !fm.fileExists(atPath: dest.path) {
                            try? fm.copyItem(at: item, to: dest)
                        }
                    }
                }
            }
        }
        return target
    }

    private static func readText(_ url: URL) -> String? {
        try? String(contentsOf: url, encoding: .utf8)
    }

    private static func jsString(_ value: String) -> String {
        let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed])
        return data.flatMap { String(data: $0, encoding: .utf8) } ?? "\"\(value)\""
    }

    private static func jsValue(_ value: String) -> String {
        switch value.lowercased() {
        case "on", "true", "1", "yes": return "true"
        case "off", "false", "0", "no": return "false"
        default:
            if Double(value) != nil { return value }
            return jsString(value)
        }
    }

    private static func pretty(_ value: Any?) -> String {
        guard let value else { return "null" }
        let data = try? JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted, .sortedKeys, .fragmentsAllowed])
        return data.flatMap { String(data: $0, encoding: .utf8) } ?? String(describing: value)
    }

    private static func dict(_ value: Any?) -> [String: Any] { value as? [String: Any] ?? [:] }

    private static func number(_ value: Any?) -> Double {
        if let n = value as? NSNumber { return n.doubleValue }
        if let s = value as? String { return Double(s) ?? 0 }
        return 0
    }

    private static func delta(_ a: Any?, _ b: Any?) -> Double { number(b) - number(a) }

    private static func run(_ args: [String]) throws {
        let command = args.first ?? "status"
        switch command {
        case "version":
            print("xSOA \(XSOA.version)")

        case "detect":
            let info = PlatformDetector.detect()
            print("Spicetify : \(info.spicetifyVersion ?? "not found")")
            print("Spotify   : \(info.spotifyVersion ?? "unknown")  @ \(info.spotifyPath.path)")
            print("xpui      : \(info.xpuiPath.path)")
            print("Flags     : \(info.launchFlags.joined(separator: " "))")
            print("Patch keys: \(info.patchKeys.joined(separator: ", "))")

        case "status":
            let info = PlatformDetector.detect()
            let index = readText(info.xpuiPath.appendingPathComponent("index.html")) ?? ""
            let state = PatchEngine.readState(in: backupDir())
            let ids = state?.patches.map(\.id) ?? []
            let runtime = index.contains("xsoa-runtime.js")
            let prefs = Prefs.status(info)
            let gpu = GPU.status(info)
            let trimmer = Trimmer.status(root: projectRoot(), backupDir: backupDir())
            print(Paint.head("Spotify \(info.spotifyVersion ?? "?")  (Spicetify \(info.spicetifyVersion ?? "?"))"))
            print("  \(Paint.label("xSOA runtime injected :")) \(runtime ? Paint.ok("yes") : Paint.bad("no"))")
            print("  \(Paint.label("patches               :")) \(Paint.value(ids.isEmpty ? "(none)" : ids.joined(separator: ", ")))")
            print("  \(Paint.label("launch flags          :")) \(Paint.value(info.launchFlags.isEmpty ? "(none)" : info.launchFlags.joined(separator: " ")))")
            print("  \(Paint.label("hardware acceleration :")) \(Paint.value(prefs.hardwareAcceleration))")
            print("  \(Paint.label("GPU preference        :")) \(Paint.value(gpu.value ?? "not set"))")
            let trimText = trimmer.running
                ? "running (pid \(trimmer.pid ?? 0)), autostart \(trimmer.autostart ? "on" : "off")"
                : "stopped, autostart \(trimmer.autostart ? "on" : "off")"
            print("  \(Paint.label("memory trimmer        :")) \(trimmer.built ? Paint.ok(trimText) : Paint.warn("not built"))")
            print("  \(Paint.label("runtime files         :")) \(Paint.value(state?.created.joined(separator: ", ") ?? "(none)"))")

        case "apply":
            let info = PlatformDetector.detect()
            let patches = try PatchEngine.optimize(
                xpuiPath: info.xpuiPath,
                backupDir: backupDir(),
                spotifyVersion: info.spotifyVersion,
                requestedIds: nil
            )
            let flags = try Flags.apply(configURL: info.spicetifyConfig, backupDir: backupDir())
            let spotifyRunning = ProcessRunner.isSpotifyRunning()
            let hardware = spotifyRunning ? false : Prefs.setHardwareAcceleration(info, backupDir: backupDir())
            let gpu = GPU.setHighPerformance(info, backupDir: backupDir())
            print(Paint.title("xSOA apply"))
            print("  \(Paint.ok("ok   ")) patches: \(Paint.value(patches.applied.map(\.id).joined(separator: ", ")))")
            for failure in patches.failed { print("        \(Paint.warn("skipped")) \(failure)") }
            print("  \(Paint.ok("ok   ")) flags: +\(flags.added.count) added (\(flags.total) total)")
            if spotifyRunning {
                print("  \(Paint.warn("skip ")) hardware acceleration (Spotify running - close it first)")
            } else {
                print("  \(hardware ? Paint.ok("ok   ") : Paint.warn("skip ")) hardware acceleration")
            }
            print("  \(gpu ? Paint.ok("ok   ") : Paint.warn("skip ")) GPU preference")
            print(Paint.label("Undo everything with:  xsoa restore"))

        case "optimize":
            let ids = args.dropFirst().first?.split(separator: ",").map(String.init)
            let info = PlatformDetector.detect()
            let result = try PatchEngine.optimize(
                xpuiPath: info.xpuiPath,
                backupDir: backupDir(),
                spotifyVersion: info.spotifyVersion,
                requestedIds: ids
            )
            for patch in result.applied { print("  applied  \(patch.id) (\(patch.risk) risk)") }
            for failure in result.failed { print("  skipped  \(failure)") }

        case "restore":
            let info = PlatformDetector.detect()
            let files = PatchEngine.restore(xpuiPath: info.xpuiPath, backupDir: backupDir())
            let flags = Flags.restore(configURL: info.spicetifyConfig, backupDir: backupDir())
            let prefs = Prefs.restore(backupDir: backupDir())
            let gpu = GPU.restore(backupDir: backupDir())
            print(Paint.title("xSOA restore"))
            print("  \(Paint.label("patches :")) \(files ? Paint.ok("restored") : Paint.warn("no state found"))")
            print("  \(Paint.label("flags   :")) \(flags ? Paint.ok("restored") : Paint.warn("no flag backup"))")
            print("  \(Paint.label("prefs   :")) \(prefs ? Paint.ok("restored") : Paint.warn("no prefs backup"))")
            print("  \(Paint.label("gpu     :")) \(gpu ? Paint.ok("restored") : Paint.warn("no gpu backup"))")

        case "bench":
            let rest = Array(args.dropFirst())
            var seconds = 20
            var asJSON = false
            var i = 0
            while i < rest.count {
                if rest[i] == "--seconds", i + 1 < rest.count {
                    seconds = Int(rest[i + 1]) ?? 20
                    i += 2
                } else if rest[i] == "--json" {
                    asJSON = true
                    i += 1
                } else {
                    i += 1
                }
            }
            seconds = max(2, min(300, seconds))
            let beforeExpr = "window.__xsoa ? ({report: window.__xsoa.report(), loafCount: window.__xsoa.loafCount()}) : null"
            let before = dict(try CDP.evaluate(beforeExpr))
            let loafStart = Int(number(before["loafCount"]))
            Thread.sleep(forTimeInterval: TimeInterval(seconds))
            let afterExpr = "window.__xsoa ? ({report: window.__xsoa.report(), loaf: window.__xsoa.loaf(\(loafStart))}) : null"
            let after = dict(try CDP.evaluate(afterExpr))
            let beforeStats = dict(dict(before["report"])["stats"])
            let afterStats = dict(dict(after["report"])["stats"])
            let afterLoaf = dict(after["loaf"])
            let afterReport = dict(after["report"])
            let result: [String: Any] = [
                "seconds": seconds,
                "version": afterReport["version"] ?? "not active",
                "longTasks": delta(beforeStats["longTasks"], afterStats["longTasks"]),
                "longTaskTotalMs": delta(beforeStats["longTaskTotalMs"], afterStats["longTaskTotalMs"]),
                "loafFrames": number(afterLoaf["frames"]),
                "styleLayoutMs": number(afterLoaf["styleLayoutMs"]),
                "blockingMs": number(afterLoaf["blockingMs"]),
                "heapMB": number(afterReport["heapMB"]),
                "nodes": number(afterReport["nodes"]),
                "p95Ms": number(dict(afterReport["raf"])["p95Ms"]),
                "topScripts": afterLoaf["topScripts"] ?? [],
            ]
            if asJSON {
                print(pretty(result))
            } else {
                print(Paint.title("xSOA bench: \(seconds)s"))
                print("  \(Paint.label("version       :")) \(Paint.value(String(describing: result["version"] ?? "?")))")
                print("  \(Paint.label("long tasks    :")) \(Paint.value("\(Int(number(result["longTasks"])))  (\(Int(number(result["longTaskTotalMs"]))) ms total)"))")
                print("  \(Paint.label("LoAF frames   :")) \(Paint.value(String(Int(number(result["loafFrames"])))))")
                print("  \(Paint.label("style/layout  :")) \(Paint.value("\(Int(number(result["styleLayoutMs"]))) ms"))")
                print("  \(Paint.label("blocking      :")) \(Paint.value("\(Int(number(result["blockingMs"]))) ms"))")
                print("  \(Paint.label("heap / nodes  :")) \(Paint.value("\(Int(number(result["heapMB"]))) MB / \(Int(number(result["nodes"])))"))")
                print("  \(Paint.label("rAF p95       :")) \(Paint.value("\(number(result["p95Ms"])) ms"))")
                print("  top scripts   : \(pretty(result["topScripts"]))")
            }

        case "runtime":
            let sub = args.dropFirst().first ?? "status"
            if sub == "set" {
                let key = args.count > 2 ? args[2] : ""
                let value = args.count > 3 ? args[3] : ""
                guard !key.isEmpty, !value.isEmpty else {
                    throw NSError(domain: "xsoa", code: 15, userInfo: [NSLocalizedDescriptionKey: "Usage: xsoa runtime set <key> <value>"])
                }
                let result = try CDP.evaluate(
                    "window.__xsoa ? window.__xsoa.set(\(jsString(key)), \(jsValue(value))) : null"
                )
                print("set \(key) = \(pretty(result))")
            } else if sub == "raf" {
                let value = args.count > 2 ? args[2] : "60"
                let result = try CDP.evaluate(
                    "window.__xsoa ? window.__xsoa.set('rafCap', \(jsValue(value))) : null"
                )
                print("rafCap = \(pretty(result))")
            } else {
                let report = dict(try CDP.evaluate("window.__xsoa ? window.__xsoa.report() : null"))
                let failures = (report["failed"] as? [String]) ?? []
                print("\(Paint.label("version :")) \(Paint.value(String(describing: report["version"] ?? "not active")))")
                print("\(Paint.label("active  :")) \(Paint.value((report["active"] as? [String])?.joined(separator: ", ") ?? "(none)"))")
                print("\(Paint.label("failed  :")) \(failures.isEmpty ? Paint.ok("(none)") : Paint.bad(failures.joined(separator: ", ")))")
                print("cfg     : \(pretty(report["cfg"]))")
                print("raf     : \(pretty(report["raf"]))")
                print("stats   : \(pretty(report["stats"]))")
            }

        case "hud":
            let on = (args.dropFirst().first ?? "on").lowercased()
            let value = on == "on" || on == "true" || on == "1"
            let result = try CDP.evaluate("window.__xsoa ? window.__xsoa.hud(\(value)) : null")
            print("hud \(value ? "on" : "off"): \(pretty(result))")

        case "mods":
            let sub = args.dropFirst().first ?? "list"
            if sub == "block" || sub == "unblock", args.count > 2 {
                let pattern = jsString(args[2])
                let method = sub == "block" ? "blockExtension" : "unblockExtension"
                let result = try CDP.evaluate("window.__xsoa ? window.__xsoa.\(method)(\(pattern)) : null")
                print("blocked: \(pretty(result))")
            } else if sub == "filter" && args.count > 2 {
                let value = args[2].lowercased() == "on" ? "true" : "false"
                let result = try CDP.evaluate("window.__xsoa ? window.__xsoa.set('extensionFilter', \(value)) : null")
                print("extensionFilter = \(pretty(result))")
            } else {
                let result = try CDP.evaluate("window.__xsoa ? window.__xsoa.blockedExtensions() : null")
                print("blocked patterns: \(pretty(result))")
            }

        case "spicy":
            let on = (args.dropFirst().first ?? "on").lowercased()
            let value = on == "on" || on == "true" || on == "1"
            let result = try CDP.evaluate("window.__xsoa ? window.__xsoa.set('spicyTune', \(value)) : null")
            print("spicyTune = \(pretty(result))")

        case "prefs":
            let status = Prefs.status(PlatformDetector.detect())
            print("prefs : \(status.path)")
            print("  hardware acceleration : \(status.hardwareAcceleration)")
            print("  Spotify running       : \(status.running)")

        case "gpu":
            let status = GPU.status(PlatformDetector.detect())
            print("target        : \(status.target)")
            print("value         : \(status.value ?? "not set")")
            print("high performance: \(status.highPerformance)")

        case "trimmer":
            let status = Trimmer.status(root: projectRoot(), backupDir: backupDir())
            print("built     : \(status.built)")
            print("running   : \(status.running ? "yes (pid \(status.pid ?? 0))" : "no")")
            print("autostart : \(status.autostart)")
            print("state     : \(status.statePresent ? "present" : "absent")")

        case "doctor":
            let info = PlatformDetector.detect()
            let prefs = Prefs.status(info)
            let gpu = GPU.status(info)
            let trimmer = Trimmer.status(root: projectRoot(), backupDir: backupDir())
            let state = PatchEngine.readState(in: backupDir())
            print(Paint.title("xSOA doctor"))
            print("  \(Paint.label("platform  :")) \(Paint.value(info.kind.rawValue))")
            print("  \(Paint.label("spotify   :")) \(Paint.value("\(info.spotifyVersion ?? "unknown") @ \(info.spotifyPath.path)"))")
            print("  \(Paint.label("spicetify :")) \(Paint.value(info.spicetifyVersion ?? "not found"))")
            let xpuiOK = FileManager.default.fileExists(atPath: info.xpuiPath.appendingPathComponent("index.html").path)
            print("  \(Paint.label("xpui      :")) \(xpuiOK ? Paint.ok("present") : Paint.bad("missing"))")
            print("  \(Paint.label("patches   :")) \(Paint.value(String(state?.patches.count ?? 0)))")
            print("  \(Paint.label("flags     :")) \(Paint.value(String(info.launchFlags.count)))")
            print("  \(Paint.label("prefs     :")) \(Paint.value(prefs.hardwareAcceleration))")
            print("  \(Paint.label("gpu       :")) \(Paint.value(gpu.value ?? "not set"))")
            print("  \(Paint.label("trimmer   :")) \(trimmer.built ? (trimmer.running ? Paint.ok("running") : Paint.warn("stopped")) : Paint.warn("not built"))")

        case "update":
            let mode = args.dropFirst().first ?? "check"
            let manifest = try Updater.fetchManifest()
            guard let plan = Updater.plan(currentVersion: XSOA.version, manifest: manifest) else {
                if mode != "auto" { print("up to date (\(manifest.version))") }
                return
            }
            if mode == "check" {
                print("latest: \(manifest.version) (installed \(XSOA.version))")
                print("update available: \(plan.asset.name)")
                print("sha256: \(plan.asset.sha256)")
                return
            }

            let url = URL(string: plan.asset.url)!
            let data = try Updater.download(from: url)
            guard Updater.verify(data, sha256: plan.asset.sha256) else {
                throw NSError(domain: "xsoa", code: 5, userInfo: [NSLocalizedDescriptionKey: "checksum mismatch"])
            }
            let executable = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL
            let staged = try Updater.stage(data: data, in: executable.deletingLastPathComponent())
            try Updater.finalize(executableURL: executable, stagedURL: staged)
            let apply = ProcessRunner.run(executable.path, arguments: ["apply", "--after-update"])
            if apply.code != 0 {
                _ = Updater.rollback(executableURL: executable)
                throw NSError(domain: "xsoa", code: 6, userInfo: [NSLocalizedDescriptionKey: "re-apply failed; rolled back"])
            }
            if mode != "auto" { print("updated to \(manifest.version) and re-applied patches") }

        case "help", "-h", "--help":
            print("xSOA \(XSOA.version) (Swift)")
            print("Commands: version, detect, status, doctor, apply, optimize <ids>, restore,")
            print("          bench [--seconds N] [--json], runtime [set|raf], hud, mods,")
            print("          spicy, prefs, gpu, trimmer, update")

        default:
            throw NSError(
                domain: "xsoa",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "Unknown command: \(command)"]
            )
        }
    }
}
