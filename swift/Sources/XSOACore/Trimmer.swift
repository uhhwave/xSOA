import Foundation

public struct TrimmerStatus {
    public var built: Bool
    public var running: Bool
    public var pid: Int?
    public var autostart: Bool
    public var statePresent: Bool
}

public enum Trimmer {
    private static let runKey = #"HKCU\Software\Microsoft\Windows\CurrentVersion\Run"#
    private static let runName = "xSOA-Trimmer"

    public static func status(root: URL, backupDir: URL) -> TrimmerStatus {
        #if os(Windows)
        let fm = FileManager.default
        let sourceExe = root.appendingPathComponent("bin/xsoa-trimmer.exe")
        let installedExe = root.appendingPathComponent("xsoa-trimmer.exe")
        let exe = fm.fileExists(atPath: installedExe.path) ? installedExe : sourceExe
        let built = fm.fileExists(atPath: exe.path)
        let tasklist = ProcessRunner.run(
            #"C:\Windows\System32\tasklist.exe"#,
            arguments: ["/FI", "IMAGENAME eq xsoa-trimmer.exe", "/NH"]
        )
        var pid: Int?
        if let match = try? NSRegularExpression(pattern: #"xsoa-trimmer\.exe\s+(\d+)"#)
            .firstMatch(in: tasklist.stdout, range: NSRange(tasklist.stdout.startIndex..., in: tasklist.stdout)),
           match.numberOfRanges > 1,
           let range = Range(match.range(at: 1), in: tasklist.stdout) {
            pid = Int(tasklist.stdout[range])
        }
        let run = ProcessRunner.run(#"C:\Windows\System32\reg.exe"#, arguments: ["query", runKey, "/v", runName])
        let autostart = run.stdout.localizedCaseInsensitiveContains("xsoa-trimmer.exe")
        let local = ProcessInfo.processInfo.environment["LOCALAPPDATA"]
            ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("AppData/Local").path
        let state = URL(fileURLWithPath: local).appendingPathComponent("xSOA/trimmer-state.json")
        return TrimmerStatus(
            built: built,
            running: pid != nil,
            pid: pid,
            autostart: autostart,
            statePresent: FileManager.default.fileExists(atPath: state.path)
        )
        #else
        _ = backupDir
        return TrimmerStatus(built: false, running: false, pid: nil, autostart: false, statePresent: false)
        #endif
    }
}
