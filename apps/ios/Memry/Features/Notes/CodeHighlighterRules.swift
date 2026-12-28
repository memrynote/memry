import Foundation
import SwiftUI
import Synchronization
import UIKit

extension CodeHighlighter {
    enum SchemeKey: UInt8, Hashable, Sendable {
        case dynamic = 0
        case light = 1
        case dark = 2

        init(_ colorScheme: ColorScheme?) {
            switch colorScheme {
            case .light: self = .light
            case .dark: self = .dark
            case nil: self = .dynamic
            @unknown default: self = .dynamic
            }
        }
    }

    struct CacheKey: Hashable, Sendable {
        let code: String
        let familyId: UInt8
        let scheme: SchemeKey
    }

    struct HighlightCache: Sendable {
        static let maxEntries = 128
        static let maxTotalBytes = 512 * 1024
        static let maxSingleEntryBytes = 128 * 1024

        private var entries: [CacheKey: (value: AttributedString, cost: Int)] = [:]
        private var order: [CacheKey] = []
        private var totalBytes = 0

        mutating func get(_ key: CacheKey) -> AttributedString? {
            guard let hit = entries[key] else { return nil }
            if order.last != key, let idx = order.firstIndex(of: key) {
                order.remove(at: idx)
                order.append(key)
            }
            return hit.value
        }

        mutating func insert(_ value: AttributedString, for key: CacheKey, cost: Int) {
            guard cost <= Self.maxSingleEntryBytes else { return }
            if let existing = entries.updateValue((value, cost), forKey: key) {
                totalBytes -= existing.cost
                if let idx = order.firstIndex(of: key) { order.remove(at: idx) }
            }
            totalBytes += cost
            order.append(key)
            while (entries.count > Self.maxEntries || totalBytes > Self.maxTotalBytes), !order.isEmpty {
                let evicted = order.removeFirst()
                if let removed = entries.removeValue(forKey: evicted) {
                    totalBytes -= removed.cost
                }
            }
        }

        mutating func removeAll() {
            entries.removeAll(keepingCapacity: false)
            order.removeAll(keepingCapacity: false)
            totalBytes = 0
        }
    }

    // Dynamic and fixed light/dark UIColor tables built once so scanning never
    // allocates UIColor closures per token.
    private static let dynamicColors: [UIColor] = [
        Tokens.Code.plain.uiColor,
        Tokens.Code.keyword.uiColor,
        Tokens.Code.function.uiColor,
        Tokens.Code.string.uiColor,
        Tokens.Code.constant.uiColor,
        Tokens.Code.variable.uiColor,
        Tokens.Code.comment.uiColor
    ]
    private static let lightColors: [UIColor] = [
        Tokens.Code.plain.light.uiColor,
        Tokens.Code.keyword.light.uiColor,
        Tokens.Code.function.light.uiColor,
        Tokens.Code.string.light.uiColor,
        Tokens.Code.constant.light.uiColor,
        Tokens.Code.variable.light.uiColor,
        Tokens.Code.comment.light.uiColor
    ]
    private static let darkColors: [UIColor] = [
        Tokens.Code.plain.dark.uiColor,
        Tokens.Code.keyword.dark.uiColor,
        Tokens.Code.function.dark.uiColor,
        Tokens.Code.string.dark.uiColor,
        Tokens.Code.constant.dark.uiColor,
        Tokens.Code.variable.dark.uiColor,
        Tokens.Code.comment.dark.uiColor
    ]

    static func palette(for scheme: SchemeKey) -> [UIColor] {
        switch scheme {
        case .dynamic: dynamicColors
        case .light: lightColors
        case .dark: darkColors
        }
    }

    struct Rules: Sendable {
        let familyId: UInt8
        let keywords: Set<Substring>
        let constants: Set<Substring>
        let types: Set<Substring>
        /// Words after which the next identifier is a definition's name.
        let declarers: Set<Substring>
        let lineComments: [[UInt8]]
        let blockComment: ([UInt8], [UInt8])?
        let allowsBacktick: Bool
        let dollarIdentifiers: Bool

        private init(
            familyId: UInt8,
            keywords: Set<Substring> = [],
            constants: Set<Substring> = Self.defaultConstants,
            types: Set<Substring> = [],
            declarers: Set<Substring> = [],
            lineComments: [String] = [],
            blockComment: (String, String)? = nil,
            allowsBacktick: Bool = false,
            dollarIdentifiers: Bool = false
        ) {
            self.familyId = familyId
            self.keywords = keywords
            self.constants = constants
            self.types = types
            self.declarers = declarers
            self.lineComments = lineComments.map { Array($0.utf8) }
            self.blockComment = blockComment.map { (Array($0.0.utf8), Array($0.1.utf8)) }
            self.allowsBacktick = allowsBacktick
            self.dollarIdentifiers = dollarIdentifiers
        }

        @inline(__always)
        func isQuoteByte(_ byte: UInt8) -> Bool {
            byte == 0x22 || byte == 0x27 || (allowsBacktick && byte == 0x60)
        }

        @inline(__always)
        func isQuoteChar(_ char: Character) -> Bool {
            char == "\"" || char == "'" || (allowsBacktick && char == "`")
        }

        static func of(_ language: String?) -> Rules {
            guard let language, !language.isEmpty else { return prose }
            let key = language.lowercased()
            if proseNames.contains(key) { return prose }
            return byLanguage[key] ?? fallback
        }

        private static let defaultConstants: Set<Substring> = [
            "true", "false", "null", "nil", "None", "True", "False", "undefined"
        ]

        private static let proseNames: Set<String> = [
            "", "text", "plaintext", "plain", "txt", "markdown", "md", "mermaid", "latex"
        ]

        private static func wordSet(_ raw: String) -> Set<Substring> {
            Set(raw.split(separator: " "))
        }

        private static let prose = Rules(familyId: 0, constants: [])

        private static let fallback = Rules(
            familyId: 1,
            lineComments: ["//", "#"],
            blockComment: ("/*", "*/")
        )

        private static let javaScript = Rules(
            familyId: 2,
            keywords: wordSet("""
                const let var function return if else for while do switch case break \
                continue new class extends import export from default async await try \
                catch finally throw typeof instanceof in of this super yield interface \
                type enum implements public private protected readonly static as void
                """),
            types: ["string", "number", "boolean", "any", "unknown", "never", "object"],
            declarers: ["function", "class", "interface", "type", "enum"],
            lineComments: ["//"],
            blockComment: ("/*", "*/"),
            allowsBacktick: true,
            dollarIdentifiers: true
        )

        private static let python = Rules(
            familyId: 3,
            keywords: wordSet("""
                def return if elif else for while in not and or is import from as class \
                try except finally raise with lambda yield pass break continue global \
                nonlocal async await assert del
                """),
            types: ["int", "str", "float", "bool", "list", "dict", "set", "tuple"],
            declarers: ["def", "class"],
            lineComments: ["#"]
        )

        private static let swift = Rules(
            familyId: 4,
            keywords: wordSet("""
                let var func return if else guard for while in switch case default break \
                continue struct class enum protocol extension import init self Self \
                throws throw try await async private public internal fileprivate static \
                some any where as is
                """),
            declarers: ["func", "struct", "class", "enum", "protocol"],
            lineComments: ["//"],
            blockComment: ("/*", "*/")
        )

        private static let rust = Rules(
            familyId: 5,
            keywords: wordSet("""
                fn let mut pub use mod struct enum impl trait for in if else match loop \
                while return break continue as ref move self Self crate super where \
                async await dyn const static unsafe type
                """),
            constants: ["true", "false", "None", "Some", "Ok", "Err"],
            declarers: ["fn", "struct", "enum", "trait", "impl", "mod"],
            lineComments: ["//"],
            blockComment: ("/*", "*/")
        )

        private static let go = Rules(
            familyId: 6,
            keywords: wordSet("""
                func package import var const type struct interface map chan go defer \
                return if else for range switch case default break continue select
                """),
            declarers: ["func", "type"],
            lineComments: ["//"],
            blockComment: ("/*", "*/")
        )

        private static let cFamily = Rules(
            familyId: 7,
            keywords: wordSet("""
                public private protected static final class interface extends implements \
                return if else for while do switch case break continue new void int \
                long double float bool boolean char struct namespace using include \
                fun val var override const auto
                """),
            declarers: ["class", "interface", "struct", "fun"],
            lineComments: ["//"],
            blockComment: ("/*", "*/")
        )

        private static let shell = Rules(
            familyId: 8,
            keywords: wordSet("""
                if then else elif fi for in do done while case esac function return \
                export local echo exit set unset
                """),
            lineComments: ["#"],
            dollarIdentifiers: true
        )

        private static let sql: Rules = {
            let lower = """
                select from where insert into values update set delete create table alter \
                drop index join left right inner outer on group by order having limit as \
                and or not null is in distinct primary key foreign references
                """.split(separator: " ")
            let upper = lower.map { Substring($0.uppercased()) }
            return Rules(
                familyId: 9,
                keywords: Set(lower + upper),
                lineComments: ["--"],
                blockComment: ("/*", "*/")
            )
        }()

        private static let ruby = Rules(
            familyId: 10,
            keywords: wordSet("""
                def end if elsif else unless while until for in do return class module \
                require yield begin rescue ensure self
                """),
            declarers: ["def", "class", "module"],
            lineComments: ["#"]
        )

        private static let config = Rules(familyId: 11, lineComments: ["#"])
        private static let css = Rules(familyId: 12, blockComment: ("/*", "*/"))
        private static let markup = Rules(familyId: 13, blockComment: ("<!--", "-->"))
        private static let json = Rules(familyId: 14)

        private static let byLanguage: [String: Rules] = [
            "javascript": javaScript, "js": javaScript, "jsx": javaScript,
            "typescript": javaScript, "ts": javaScript, "tsx": javaScript,
            "python": python, "py": python,
            "swift": swift,
            "rust": rust, "rs": rust,
            "go": go, "golang": go,
            "java": cFamily, "kotlin": cFamily, "kt": cFamily,
            "c": cFamily, "cpp": cFamily, "c++": cFamily,
            "csharp": cFamily, "cs": cFamily, "c#": cFamily,
            "shell": shell, "shellscript": shell, "bash": shell, "sh": shell, "zsh": shell,
            "sql": sql,
            "ruby": ruby, "rb": ruby,
            "yaml": config, "yml": config, "toml": config,
            "css": css, "scss": css,
            "html": markup, "xml": markup,
            "json": json
        ]
    }
}
