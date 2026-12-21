import Foundation

public struct ProcessResult {
    public var stdout: String
    public var stderr: String
    public var code: Int32
}

public enum ProcessRunner {
    @discardableResult
    public static func run(_ executable: String, arguments: [String]) -> ProcessResult {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        let out = Pipe()
        let err = Pipe()
        process.standardOutput = out
        process.standardError = err
        do {
            try process.run()
            process.waitUntilExit()
            return ProcessResult(
                stdout: String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? "",
                stderr: String(data: err.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? "",
                code: process.terminationStatus
            )
        } catch {
            return ProcessResult(stdout: "", stderr: error.localizedDescription, code: -1)
        }
    }

    public static func isSpotifyRunning() -> Bool {
        #if os(Windows)
        let result = run(#"C:\Windows\System32\tasklist.exe"#, arguments: ["/FI", "IMAGENAME eq Spotify.exe", "/NH"])
        return result.stdout.localizedCaseInsensitiveContains("Spotify.exe")
        #else
        let result = run("/usr/bin/pgrep", arguments: ["-f", "Spotify"])
        return result.code == 0 && !result.stdout.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        #endif
    }
}
