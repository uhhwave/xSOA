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
            print("Spotify \(info.spotifyVersion ?? "?")  (Spicetify \(info.spicetifyVersion ?? "?"))")
            print("  xSOA runtime injected : \(runtime ? "yes" : "no")")
            print("  patches               : \(ids.isEmpty ? "(none)" : ids.joined(separator: ", "))")
            print("  launch flags          : \(info.launchFlags.isEmpty ? "(none)" : info.launchFlags.joined(separator: " "))")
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
            print("xSOA apply")
            print("  ok    patches: \(patches.applied.map(\.id).joined(separator: ", "))")
            for failure in patches.failed { print("        skipped \(failure)") }
            print("  ok    flags: +\(flags.added.count) added (\(flags.total) total)")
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
            print("xSOA restore")
            print("  patches: \(files ? "restored" : "no state found")")
            print("  flags  : \(flags ? "restored" : "no flag backup")")

        case "update":
            let manifest = try Updater.fetchManifest()
            print("latest: \(manifest.version) (installed \(XSOA.version))")
            if let plan = Updater.plan(currentVersion: XSOA.version, manifest: manifest) {
                print("update available: \(plan.asset.name)")
                print("sha256: \(plan.asset.sha256)")
            } else {
                print("up to date")
            }

        case "help", "-h", "--help":
            print("xSOA \(XSOA.version) (Swift)")
            print("Commands: version, detect, status, apply, optimize <ids>, restore, update")

        default:
            throw NSError(
                domain: "xsoa",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "Unknown command: \(command)"]
            )
        }
    }
}
