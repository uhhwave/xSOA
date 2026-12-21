import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct ReleaseAsset: Codable {
    public var name: String
    public var url: String
    public var sha256: String
}

public struct ReleaseManifest: Codable {
    public var version: String
    public var notes: String?
    public var assets: [String: ReleaseAsset]

    public func asset(for key: String) -> ReleaseAsset? { assets[key] }
}

public struct UpdatePlan {
    public var manifest: ReleaseManifest
    public var asset: ReleaseAsset
}

public enum Updater {
    public static let manifestURL = URL(string: "https://github.com/uhhwave/xSOA/releases/latest/download/manifest.json")!

    public static func platformKey() -> String {
        #if os(Windows)
        return "windows-x86_64"
        #elseif os(macOS)
        #if arch(arm64)
        return "macos-arm64"
        #else
        return "macos-x86_64"
        #endif
        #else
        #if arch(arm64)
        return "linux-aarch64"
        #else
        return "linux-x86_64"
        #endif
        #endif
    }

    /// Returns -1 if a < b, 0 if equal, 1 if a > b.
    public static func compareVersions(_ a: String, _ b: String) -> Int {
        let parse: (String) -> [Int] = { value in
            value.split(whereSeparator: { !$0.isNumber }).compactMap { Int($0) }
        }
        let left = parse(a)
        let right = parse(b)
        for i in 0..<max(left.count, right.count) {
            let l = i < left.count ? left[i] : 0
            let r = i < right.count ? right[i] : 0
            if l != r { return l < r ? -1 : 1 }
        }
        return 0
    }

    public static func fetchManifest(from url: URL = manifestURL) throws -> ReleaseManifest {
        let semaphore = DispatchSemaphore(value: 0)
        var result: Result<Data, Error>!
        let task = URLSession.shared.dataTask(with: url) { data, response, error in
            if let error { result = .failure(error) }
            else if let data { result = .success(data) }
            else { result = .failure(NSError(domain: "xsoa", code: 3, userInfo: nil)) }
            semaphore.signal()
        }
        task.resume()
        semaphore.wait()
        return try JSONDecoder().decode(ReleaseManifest.self, from: result.get())
    }

    public static func download(from url: URL) throws -> Data {
        let semaphore = DispatchSemaphore(value: 0)
        var result: Result<Data, Error>!
        let task = URLSession.shared.dataTask(with: url) { data, _, error in
            if let error { result = .failure(error) }
            else if let data { result = .success(data) }
            else { result = .failure(NSError(domain: "xsoa", code: 4, userInfo: nil)) }
            semaphore.signal()
        }
        task.resume()
        semaphore.wait()
        return try result.get()
    }

    public static func verify(_ data: Data, sha256 expected: String) -> Bool {
        SHA256.hash(data: data).lowercased() == expected.lowercased()
    }

    public static func plan(currentVersion: String, manifest: ReleaseManifest) -> UpdatePlan? {
        guard compareVersions(manifest.version, currentVersion) > 0,
              let asset = manifest.asset(for: platformKey()) else { return nil }
        return UpdatePlan(manifest: manifest, asset: asset)
    }

    @discardableResult
    public static func stage(data: Data, in directory: URL, name: String = "xsoa.new") throws -> URL {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let staged = directory.appendingPathComponent(name)
        try data.write(to: staged, options: .atomic)
        return staged
    }

    /// Extracts a release archive (tar.gz on Linux, zip on Windows) into a
    /// staging directory and returns the path of the new executable.
    public static func extract(data: Data, to directory: URL, executableName: String) throws -> URL {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let archive = directory.appendingPathComponent("xsoa-release-archive")
        try data.write(to: archive, options: .atomic)

        #if os(Windows)
        let zip = directory.appendingPathComponent("xsoa-release.zip")
        try? FileManager.default.removeItem(at: zip)
        try FileManager.default.moveItem(at: archive, to: zip)
        let script = "Expand-Archive -Force -LiteralPath '\(zip.path)' -DestinationPath '\(directory.path)'"
        let result = ProcessRunner.run(
            #"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"#,
            arguments: ["-NoProfile", "-Command", script]
        )
        if result.code != 0 {
            throw NSError(domain: "xsoa", code: 7, userInfo: [NSLocalizedDescriptionKey: result.stderr])
        }
        #else
        let result = ProcessRunner.run("/usr/bin/tar", arguments: ["-xzf", archive.path, "-C", directory.path])
        if result.code != 0 {
            throw NSError(domain: "xsoa", code: 8, userInfo: [NSLocalizedDescriptionKey: result.stderr])
        }
        #endif

        return directory.appendingPathComponent(executableName)
    }

    public static func finalize(executableURL: URL, stagedURL: URL) throws {
        let oldURL = executableURL.deletingLastPathComponent().appendingPathComponent("xsoa.old")
        try? FileManager.default.removeItem(at: oldURL)
        if FileManager.default.fileExists(atPath: executableURL.path) {
            try FileManager.default.moveItem(at: executableURL, to: oldURL)
        }
        try FileManager.default.moveItem(at: stagedURL, to: executableURL)
    }

    public static func rollback(executableURL: URL) -> Bool {
        let oldURL = executableURL.deletingLastPathComponent().appendingPathComponent("xsoa.old")
        guard FileManager.default.fileExists(atPath: oldURL.path) else { return false }
        try? FileManager.default.removeItem(at: executableURL)
        try? FileManager.default.moveItem(at: oldURL, to: executableURL)
        return true
    }
}
