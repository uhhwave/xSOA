import Foundation

/// Minimal INI reader/writer for Spicetify's config-xpui.ini. It preserves
/// section and key order so applying flags does not reshuffle the user's file.
public struct INIDocument {
    public struct Section {
        public var name: String
        public var order: [String] = []
        public var values: [String: String] = [:]
    }

    public var sections: [Section] = []

    public init(text: String) {
        var current: Section?
        let normalized = text
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        for raw in normalized.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty || line.hasPrefix(";") || line.hasPrefix("#") { continue }
            if line.hasPrefix("["), line.hasSuffix("]") {
                let name = String(line.dropFirst().dropLast())
                if let index = sections.firstIndex(where: { $0.name == name }) {
                    current = sections[index]
                } else {
                    current = Section(name: name)
                    sections.append(current!)
                }
                continue
            }
            guard let equal = line.firstIndex(of: "="), let section = current else { continue }
            let key = String(line[line.startIndex..<equal]).trimmingCharacters(in: .whitespaces)
            let value = String(line[line.index(after: equal)...]).trimmingCharacters(in: .whitespaces)
            if let idx = sections.firstIndex(where: { $0.name == section.name }) {
                if sections[idx].values[key] == nil { sections[idx].order.append(key) }
                sections[idx].values[key] = value
                current = sections[idx]
            }
        }
    }

    public func value(section: String, key: String) -> String? {
        sections.first(where: { $0.name == section })?.values[key]
    }

    public mutating func setValue(section: String, key: String, value: String) {
        if let idx = sections.firstIndex(where: { $0.name == section }) {
            if sections[idx].values[key] == nil { sections[idx].order.append(key) }
            sections[idx].values[key] = value
        } else {
            var sectionValue = Section(name: section)
            sectionValue.order.append(key)
            sectionValue.values[key] = value
            sections.append(sectionValue)
        }
    }

    public func text() -> String {
        var lines: [String] = []
        for section in sections {
            lines.append("[\(section.name)]")
            for key in section.order {
                lines.append("\(key) = \(section.values[key] ?? "")")
            }
            lines.append("")
        }
        return lines.joined(separator: "\n")
    }
}
