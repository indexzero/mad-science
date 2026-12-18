import Foundation

/// One remediation event reported by the fixer core from the isolated world.
///
/// The schema is closed. Nothing here can carry page text, attribute values,
/// form values, cookies, query strings, or fragments.
public struct FixerEvent: Equatable, Sendable, Codable {
    public enum Kind: String, CaseIterable, Sendable, Codable {
        case ready
        case applied
        case skipped
        case drift
        case reverted
        case invalidRule = "invalid-rule"
        case resource
        case userscriptRan = "userscript-ran"
        case scopeLeft = "scope-left"
    }

    public enum Reason: String, CaseIterable, Sendable, Codable {
        case countMismatch = "count-mismatch"
        case authorSemantics = "author-semantics"
        case outOfScope = "out-of-scope"
        case frame
        case budget
        case schema
    }

    public struct Resource: Equatable, Sendable, Codable {
        public let origin: String
        public let pathname: String
        public let initiatorType: String
    }

    public struct Browser: Equatable, Sendable, Codable {
        public let product: String
        public let version: String
        public let engine: String
    }

    public struct Build: Equatable, Sendable, Codable {
        public let coreHash: String
        public let rulesHash: String
    }

    public let v: Int
    public let kind: Kind
    public let t: Double
    public let origin: String
    public let path: String
    public let ruleId: String?
    public let matchCount: Int?
    public let attrs: [String]?
    public let reason: Reason?
    public let resource: Resource?
    public let scriptId: String?
    public let hash: String?
    public let adapter: String?
    public let browser: Browser?
    public let build: Build?
}

/// Why a message was refused. Carries key names only, never a value, so a
/// refusal can be logged without recording anything a page controls.
public enum FixerEventRejection: Error, Equatable, Sendable {
    case notAnObject
    case unknownKey(String)
    case missing(String)
    case wrongType(String)
    case outOfRange(String)
    case tooLong(String)
    case unknownValue(String)
    case malformed(String)
    case originMismatch
    case wrongWorld
}

public enum FixerEventValidator {
    public static let maxStringLength = 256
    public static let maxAttributes = 16

    static let topLevelKeys: Set<String> = [
        "v", "kind", "t", "origin", "path", "ruleId", "matchCount", "attrs",
        "reason", "resource", "scriptId", "hash", "adapter", "browser", "build",
    ]

    static let allowedAttributeNames: Set<String> = [
        "role", "aria-label", "aria-labelledby", "aria-describedby",
        "aria-controls", "aria-live", "aria-atomic", "aria-modal",
        "aria-expanded", "aria-selected", "aria-pressed", "aria-invalid",
        "tabindex", "keyboardActivation",
    ]

    /// Validates an untyped message body against the closed schema.
    ///
    /// - Parameters:
    ///   - body: the raw `WKScriptMessage.body`.
    ///   - frameOrigin: the security origin of the sending frame. When given,
    ///     the event's own `origin` must equal it.
    public static func validate(
        _ body: Any,
        frameOrigin: String?
    ) -> Result<FixerEvent, FixerEventRejection> {
        guard let object = body as? [String: Any] else {
            return .failure(.notAnObject)
        }
        do {
            return .success(try build(object, frameOrigin: frameOrigin))
        } catch let rejection as FixerEventRejection {
            return .failure(rejection)
        } catch {
            return .failure(.notAnObject)
        }
    }

    private static func build(
        _ object: [String: Any],
        frameOrigin: String?
    ) throws -> FixerEvent {
        for key in object.keys.sorted() where !topLevelKeys.contains(key) {
            throw FixerEventRejection.unknownKey(boundedKeyName(key))
        }

        let version = try requiredInt(object, "v", range: 1...1)
        let kindText = try requiredString(object, "kind", max: 32)
        guard let kind = FixerEvent.Kind(rawValue: kindText) else {
            throw FixerEventRejection.unknownValue("kind")
        }
        let time = try requiredDouble(object, "t")
        let origin = try requiredString(object, "origin", max: maxStringLength)
        guard isOrigin(origin) else { throw FixerEventRejection.malformed("origin") }
        if let frameOrigin, frameOrigin != origin {
            throw FixerEventRejection.originMismatch
        }
        let path = try requiredString(object, "path", max: maxStringLength)
        guard isStrippedPath(path) else { throw FixerEventRejection.malformed("path") }

        let ruleId = try optionalString(object, "ruleId", max: 128)
        if let ruleId, !isIdentifier(ruleId) { throw FixerEventRejection.malformed("ruleId") }
        let scriptId = try optionalString(object, "scriptId", max: 128)
        if let scriptId, !isIdentifier(scriptId) { throw FixerEventRejection.malformed("scriptId") }
        let hash = try optionalString(object, "hash", max: 64)
        if let hash, !isHex(hash) { throw FixerEventRejection.malformed("hash") }

        let matchCount = try optionalInt(object, "matchCount", range: 0...100_000)

        var attrs: [String]?
        if let raw = object["attrs"] {
            guard let list = raw as? [Any] else { throw FixerEventRejection.wrongType("attrs") }
            guard list.count <= maxAttributes else { throw FixerEventRejection.outOfRange("attrs") }
            var names: [String] = []
            for item in list {
                guard let name = item as? String else { throw FixerEventRejection.wrongType("attrs") }
                guard allowedAttributeNames.contains(name) else {
                    throw FixerEventRejection.unknownValue("attrs")
                }
                names.append(name)
            }
            attrs = names
        }

        var reason: FixerEvent.Reason?
        if let text = try optionalString(object, "reason", max: 32) {
            guard let value = FixerEvent.Reason(rawValue: text) else {
                throw FixerEventRejection.unknownValue("reason")
            }
            reason = value
        }

        var adapter: String?
        if let text = try optionalString(object, "adapter", max: 32) {
            guard text == "wkwebview" || text == "webextension" else {
                throw FixerEventRejection.unknownValue("adapter")
            }
            adapter = text
        }

        var resource: FixerEvent.Resource?
        if let raw = object["resource"] {
            let nested = try nestedObject(raw, "resource", keys: ["origin", "pathname", "initiatorType"])
            let resourceOrigin = try requiredString(nested, "origin", max: maxStringLength, label: "resource.origin")
            guard isOrigin(resourceOrigin) else { throw FixerEventRejection.malformed("resource.origin") }
            let pathname = try requiredString(nested, "pathname", max: maxStringLength, label: "resource.pathname")
            guard isStrippedPath(pathname) else { throw FixerEventRejection.malformed("resource.pathname") }
            let initiator = try requiredString(nested, "initiatorType", max: 32, label: "resource.initiatorType")
            guard isIdentifier(initiator) else { throw FixerEventRejection.malformed("resource.initiatorType") }
            resource = FixerEvent.Resource(origin: resourceOrigin, pathname: pathname, initiatorType: initiator)
        }

        var browser: FixerEvent.Browser?
        if let raw = object["browser"] {
            let nested = try nestedObject(raw, "browser", keys: ["product", "version", "engine"])
            browser = FixerEvent.Browser(
                product: try requiredString(nested, "product", max: 64, label: "browser.product"),
                version: try requiredString(nested, "version", max: 64, label: "browser.version"),
                engine: try requiredString(nested, "engine", max: 64, label: "browser.engine"))
        }

        var buildInfo: FixerEvent.Build?
        if let raw = object["build"] {
            let nested = try nestedObject(raw, "build", keys: ["coreHash", "rulesHash"])
            let coreHash = try requiredString(nested, "coreHash", max: 64, label: "build.coreHash")
            let rulesHash = try requiredString(nested, "rulesHash", max: 64, label: "build.rulesHash")
            guard isHex(coreHash) else { throw FixerEventRejection.malformed("build.coreHash") }
            guard isHex(rulesHash) else { throw FixerEventRejection.malformed("build.rulesHash") }
            buildInfo = FixerEvent.Build(coreHash: coreHash, rulesHash: rulesHash)
        }

        return FixerEvent(
            v: version, kind: kind, t: time, origin: origin, path: path,
            ruleId: ruleId, matchCount: matchCount, attrs: attrs, reason: reason,
            resource: resource, scriptId: scriptId, hash: hash, adapter: adapter,
            browser: browser, build: buildInfo)
    }

    // MARK: Field readers

    private static func nestedObject(
        _ raw: Any,
        _ label: String,
        keys: Set<String>
    ) throws -> [String: Any] {
        guard let nested = raw as? [String: Any] else {
            throw FixerEventRejection.wrongType(label)
        }
        for key in nested.keys.sorted() where !keys.contains(key) {
            throw FixerEventRejection.unknownKey("\(label).\(boundedKeyName(key))")
        }
        return nested
    }

    private static func requiredString(
        _ object: [String: Any],
        _ key: String,
        max: Int,
        label: String? = nil
    ) throws -> String {
        guard let value = try optionalString(object, key, max: max, label: label) else {
            throw FixerEventRejection.missing(label ?? key)
        }
        return value
    }

    private static func optionalString(
        _ object: [String: Any],
        _ key: String,
        max: Int,
        label: String? = nil
    ) throws -> String? {
        guard let raw = object[key] else { return nil }
        guard let value = raw as? String else {
            throw FixerEventRejection.wrongType(label ?? key)
        }
        guard value.utf16.count <= max else {
            throw FixerEventRejection.tooLong(label ?? key)
        }
        return value
    }

    private static func number(_ raw: Any) -> NSNumber? {
        guard let value = raw as? NSNumber else { return nil }
        // A JavaScript boolean bridges to NSNumber too. It is not a number.
        if CFGetTypeID(value) == CFBooleanGetTypeID() { return nil }
        return value
    }

    private static func requiredInt(
        _ object: [String: Any],
        _ key: String,
        range: ClosedRange<Int>
    ) throws -> Int {
        guard let value = try optionalInt(object, key, range: range) else {
            throw FixerEventRejection.missing(key)
        }
        return value
    }

    private static func optionalInt(
        _ object: [String: Any],
        _ key: String,
        range: ClosedRange<Int>
    ) throws -> Int? {
        guard let raw = object[key] else { return nil }
        guard let value = number(raw) else { throw FixerEventRejection.wrongType(key) }
        let double = value.doubleValue
        guard double.isFinite, double == double.rounded() else {
            throw FixerEventRejection.wrongType(key)
        }
        guard double >= Double(range.lowerBound), double <= Double(range.upperBound) else {
            throw FixerEventRejection.outOfRange(key)
        }
        return Int(double)
    }

    private static func requiredDouble(_ object: [String: Any], _ key: String) throws -> Double {
        guard let raw = object[key] else { throw FixerEventRejection.missing(key) }
        guard let value = number(raw) else { throw FixerEventRejection.wrongType(key) }
        let double = value.doubleValue
        guard double.isFinite, double >= 0 else { throw FixerEventRejection.outOfRange(key) }
        return double
    }

    // MARK: Shape checks

    /// An unknown key name is page-influenced text. Keep only a short, safe
    /// prefix of it so a refusal never records arbitrary content.
    static func boundedKeyName(_ key: String) -> String {
        let safe = key.unicodeScalars.prefix(24).map { scalar -> Character in
            let isSafe = (scalar.value < 128)
                && (CharacterSet.alphanumerics.contains(scalar) || scalar == "-" || scalar == "_")
            return isSafe ? Character(scalar) : "?"
        }
        return String(safe)
    }

    static func isOrigin(_ text: String) -> Bool {
        guard let components = URLComponents(string: text),
              let scheme = components.scheme, scheme == "http" || scheme == "https",
              let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil,
              components.path.isEmpty, components.query == nil, components.fragment == nil
        else { return false }
        return host.unicodeScalars.allSatisfy { scalar in
            scalar.value < 128
                && (CharacterSet.alphanumerics.contains(scalar) || scalar == "." || scalar == "-")
        }
    }

    static func isStrippedPath(_ text: String) -> Bool {
        text.hasPrefix("/") && !text.contains("?") && !text.contains("#")
    }

    static func isIdentifier(_ text: String) -> Bool {
        !text.isEmpty && text.unicodeScalars.allSatisfy { scalar in
            scalar.value < 128
                && (CharacterSet.alphanumerics.contains(scalar)
                    || scalar == "-" || scalar == "_" || scalar == "." || scalar == ":")
        }
    }

    static func isHex(_ text: String) -> Bool {
        !text.isEmpty && text.unicodeScalars.allSatisfy { scalar in
            ("0"..."9").contains(scalar) || ("a"..."f").contains(scalar)
        }
    }
}
