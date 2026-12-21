import Foundation

public struct AppliedPatch: Codable, Equatable {
    public var id: String
    public var risk: String
}

public struct PatchState: Codable {
    public var spotifyVersion: String?
    public var appliedAt: String
    public var patches: [AppliedPatch]
    public var backedUp: [String]
    public var created: [String]
    public var patched: [String: String]?
}

public struct OptimizeResult {
    public var applied: [AppliedPatch]
    public var failed: [String]
    public var state: PatchState
}

public enum PatchEngine {
    public static func backupURL(_ rel: String, in dir: URL) -> URL {
        let flat = rel
            .replacingOccurrences(of: "\\", with: "__")
            .replacingOccurrences(of: "/", with: "__")
        return dir.appendingPathComponent(flat)
    }

    private static func readText(_ url: URL) -> String? {
        try? String(contentsOf: url, encoding: .utf8)
    }

    private static func writeText(_ text: String, to url: URL) throws {
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try text.write(to: url, atomically: true, encoding: .utf8)
    }

    public static func readState(in dir: URL) -> PatchState? {
        guard let data = try? Data(contentsOf: dir.appendingPathComponent("state.json")) else { return nil }
        return try? JSONDecoder().decode(PatchState.self, from: data)
    }

    public static func optimize(
        xpuiPath: URL,
        backupDir: URL,
        spotifyVersion: String?,
        requestedIds: [String]?,
        patches: [Patch] = Patches.all
    ) throws -> OptimizeResult {
        let ids = requestedIds?.isEmpty == false ? requestedIds! : patches.filter(\.enabledByDefault).map(\.id)
        let unknown = ids.filter { id in !patches.contains { $0.id == id } }
        if !unknown.isEmpty {
            throw NSError(domain: "xsoa", code: 2, userInfo: [NSLocalizedDescriptionKey: "Unknown patch(es): \(unknown.joined(separator: ", "))"])
        }

        try FileManager.default.createDirectory(at: backupDir, withIntermediateDirectories: true)
        let oldState = readState(in: backupDir)
        let oldBackups = Set(oldState?.backedUp ?? [])
        let oldCreated = Set(oldState?.created ?? [])
        let oldPatched = oldState?.patched ?? [:]
        let legacyState = oldState != nil && oldState?.patched == nil

        var working: [String: String] = [:]
        var originals: [String: String] = [:]
        var backedUp: Set<String> = []
        var extraFiles: [String: String] = [:]
        var applied: [AppliedPatch] = []
        var failed: [String] = []

        let targetRels = Set(ids.compactMap { id in patches.first(where: { $0.id == id })?.target })

        // Restore previously patched targets that are not part of this run.
        for rel in oldBackups.sorted() {
            if targetRels.contains(rel) { continue }
            guard let original = readText(backupURL(rel, in: backupDir)),
                  let current = readText(xpuiPath.appendingPathComponent(rel)) else { continue }
            if legacyState || oldPatched[rel] == nil || SHA256.hash(current) == oldPatched[rel] {
                try writeText(original, to: xpuiPath.appendingPathComponent(rel))
            }
        }

        for id in ids {
            guard let patch = patches.first(where: { $0.id == id }) else { continue }
            let rel = patch.target
            if working[rel] == nil {
                guard let current = readText(xpuiPath.appendingPathComponent(rel)) else {
                    failed.append("\(id): file missing (\(rel))")
                    continue
                }
                let backup = oldBackups.contains(rel) ? readText(backupURL(rel, in: backupDir)) : nil
                let stillOurs = (legacyState && oldBackups.contains(rel))
                    || (oldPatched[rel] != nil && SHA256.hash(current) == oldPatched[rel])
                let base = (backup != nil && stillOurs) ? backup! : current
                working[rel] = base
                originals[rel] = base
                backedUp.insert(rel)
            }
            guard let result = patch.transform(working[rel]!) else {
                failed.append("\(id): pattern not found (Spotify version may have changed)")
                continue
            }
            working[rel] = result.content
            for (name, content) in result.extraFiles { extraFiles[name] = content }
            applied.append(AppliedPatch(id: id, risk: patch.risk.rawValue))
        }

        for (rel, content) in working {
            try writeText(originals[rel] ?? content, to: backupURL(rel, in: backupDir))
            try writeText(content, to: xpuiPath.appendingPathComponent(rel))
        }

        for name in oldCreated.sorted() where extraFiles[name] == nil {
            try? FileManager.default.removeItem(at: xpuiPath.appendingPathComponent(name))
        }

        var created: [String] = []
        for name in extraFiles.keys.sorted() {
            let dest = xpuiPath.appendingPathComponent(name)
            let existing = readText(dest)
            let existingIsOurs = existing?.hasPrefix("/*\n * xSOA runtime") == true
            if existing == nil || oldCreated.contains(name) || existingIsOurs {
                created.append(name)
                if backedUp.contains(name) || oldBackups.contains(name) {
                    backedUp.remove(name)
                    try? FileManager.default.removeItem(at: backupURL(name, in: backupDir))
                }
            } else if !backedUp.contains(name) {
                if let existing { try writeText(existing, to: backupURL(name, in: backupDir)) }
                backedUp.insert(name)
            }
            try writeText(extraFiles[name]!, to: dest)
        }

        var patched: [String: String] = [:]
        for rel in targetRels.sorted() {
            if let content = working[rel] { patched[rel] = SHA256.hash(content) }
        }

        let state = PatchState(
            spotifyVersion: spotifyVersion,
            appliedAt: ISO8601DateFormatter().string(from: Date()),
            patches: applied,
            backedUp: backedUp.sorted(),
            created: created.sorted(),
            patched: patched
        )
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try writeText(String(data: try encoder.encode(state), encoding: .utf8)!, to: backupDir.appendingPathComponent("state.json"))

        return OptimizeResult(applied: applied, failed: failed, state: state)
    }

    public static func restore(xpuiPath: URL, backupDir: URL) -> Bool {
        guard let state = readState(in: backupDir) else { return false }
        for name in state.created {
            try? FileManager.default.removeItem(at: xpuiPath.appendingPathComponent(name))
        }
        for rel in state.backedUp {
            guard let original = readText(backupURL(rel, in: backupDir)) else { continue }
            try? writeText(original, to: xpuiPath.appendingPathComponent(rel))
            try? FileManager.default.removeItem(at: backupURL(rel, in: backupDir))
        }
        for name in state.created {
            try? FileManager.default.removeItem(at: backupURL(name, in: backupDir))
        }
        try? FileManager.default.removeItem(at: backupDir.appendingPathComponent("state.json"))
        if let remaining = try? FileManager.default.contentsOfDirectory(at: backupDir, includingPropertiesForKeys: nil),
           remaining.isEmpty {
            try? FileManager.default.removeItem(at: backupDir)
        }
        return true
    }
}
