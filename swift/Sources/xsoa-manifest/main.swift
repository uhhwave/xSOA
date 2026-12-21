import Foundation
import XSOACore

@main
struct ManifestBuilder {
    static func main() throws {
        let args = Array(CommandLine.arguments.dropFirst())
        guard args.count >= 2 else {
            throw NSError(
                domain: "xsoa-manifest",
                code: 2,
                userInfo: [NSLocalizedDescriptionKey: "Usage: xsoa-manifest <version> <output.json> key=path ..."]
            )
        }
        let version = args[0]
        let output = URL(fileURLWithPath: args[1])

        var assets: [String: [String: String]] = [:]
        for entry in args.dropFirst(2) {
            guard let idx = entry.firstIndex(of: "=") else { continue }
            let key = String(entry[entry.startIndex..<idx])
            let path = String(entry[entry.index(after: idx)...])
            guard !path.isEmpty,
                  FileManager.default.fileExists(atPath: path),
                  let attributes = try? FileManager.default.attributesOfItem(atPath: path),
                  attributes[.type] as? FileAttributeType == .typeRegular else {
                throw NSError(
                    domain: "xsoa-manifest",
                    code: 3,
                    userInfo: [NSLocalizedDescriptionKey: "Missing or invalid asset for key \(key): \(path)"]
                )
            }
            let data = try Data(contentsOf: URL(fileURLWithPath: path))
            let name = URL(fileURLWithPath: path).lastPathComponent
            assets[key] = [
                "name": name,
                "url": "https://github.com/uhhwave/xSOA/releases/download/v\(version)/\(name)",
                "sha256": SHA256.hash(data: data),
            ]
        }

        let object: [String: Any] = [
            "version": version,
            "notes": NSNull(),
            "assets": assets,
        ]
        let data = try JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys])
        try Data(data + Data("\n".utf8)).write(to: output)
        print("Wrote \(output.path) with \(assets.count) assets")
    }
}
