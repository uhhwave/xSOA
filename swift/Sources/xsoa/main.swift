import Foundation
import XSOACore

@main
struct XSOACommand {
    static func main() throws {
        try run(Array(CommandLine.arguments.dropFirst()))
    }

    private static func backupDir() -> URL {
        URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
            .appendingPathComponent(".xsoa-backup")
    }

    private static func readText(_ url: URL) -> String? {
        try? String(contentsOf: url, encoding: .utf8)
    }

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
            let trimmer = Trimmer.status(backupDir: backupDir())
            print("Spotify \(info.spotifyVersion ?? "?")  (Spicetify \(info.spicetifyVersion ?? "?"))")
            print("  xSOA runtime injected : \(runtime ? "yes" : "no")")
            print("  patches               : \(ids.isEmpty ? "(none)" : ids.joined(separator: ", "))")
            print("  launch flags          : \(info.launchFlags.isEmpty ? "(none)" : info.launchFlags.joined(separator: " "))")
            print("  hardware acceleration : \(prefs.hardwareAcceleration)")
            print("  GPU preference        : \(gpu.value ?? "not set")")
            let trimText = trimmer.running
                ? "running (pid \(trimmer.pid ?? 0)), autostart \(trimmer.autostart ? "on" : "off")"
                : "stopped, autostart \(trimmer.autostart ? "on" : "off")"
            print("  memory trimmer        : \(trimmer.built ? trimText : "not built")")
            print("  runtime files         : \(state?.created.joined(separator: ", ") ?? "(none)")")

        case "apply":
            let info = PlatformDetector.detect()
            let patches = try PatchEngine.optimize(
                xpuiPath: info.xpuiPath,
                backupDir: backupDir(),
                spotifyVersion: info.spotifyVersion,
                requestedIds: nil
            )
            let flags = try Flags.apply(configURL: info.spicetifyConfig, backupDir: backupDir())
            let hardware = Prefs.setHardwareAcceleration(info, backupDir: backupDir())
            let gpu = GPU.setHighPerformance(info, backupDir: backupDir())
            print("xSOA apply")
            print("  ok    patches: \(patches.applied.map(\.id).joined(separator: ", "))")
            for failure in patches.failed { print("        skipped \(failure)") }
            print("  ok    flags: +\(flags.added.count) added (\(flags.total) total)")
            print("  \(hardware ? "ok   " : "skip ") hardware acceleration")
            print("  \(gpu ? "ok   " : "skip ") GPU preference")
            print("Undo everything with:  xsoa restore")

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
            print("xSOA restore")
            print("  patches : \(files ? "restored" : "no state found")")
            print("  flags   : \(flags ? "restored" : "no flag backup")")
            print("  prefs   : \(prefs ? "restored" : "no prefs backup")")
            print("  gpu     : \(gpu ? "restored" : "no gpu backup")")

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
            let status = Trimmer.status(backupDir: backupDir())
            print("built     : \(status.built)")
            print("running   : \(status.running ? "yes (pid \(status.pid ?? 0))" : "no")")
            print("autostart : \(status.autostart)")
            print("state     : \(status.statePresent ? "present" : "absent")")

        case "doctor":
            let info = PlatformDetector.detect()
            let prefs = Prefs.status(info)
            let gpu = GPU.status(info)
            let trimmer = Trimmer.status(backupDir: backupDir())
            let state = PatchEngine.readState(in: backupDir())
            print("xSOA doctor")
            print("  platform  : \(info.kind.rawValue)")
            print("  spotify   : \(info.spotifyVersion ?? "unknown") @ \(info.spotifyPath.path)")
            print("  spicetify : \(info.spicetifyVersion ?? "not found")")
            print("  xpui      : \(FileManager.default.fileExists(atPath: info.xpuiPath.appendingPathComponent("index.html").path) ? "present" : "missing")")
            print("  patches   : \(state?.patches.count ?? 0)")
            print("  flags     : \(info.launchFlags.count)")
            print("  prefs     : \(prefs.hardwareAcceleration)")
            print("  gpu       : \(gpu.value ?? "not set")")
            print("  trimmer   : \(trimmer.built ? (trimmer.running ? "running" : "stopped") : "not built")")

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
            print("          prefs, gpu, trimmer, update")

        default:
            throw NSError(
                domain: "xsoa",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "Unknown command: \(command)"]
            )
        }
    }
}
