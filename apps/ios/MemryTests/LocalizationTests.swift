import Foundation
import Testing

@testable import Memry

// #6316. Every language the Settings picker offers (`Languages.all`, desktop's
// list) ships a complete translation, so picking it never leaves the app in
// English. English is the source language and compiles to no table, so the
// completeness check reads the String Catalogs through `#filePath`; a key
// Xcode extracted without a translation fails it.
@Suite("Localization")
struct LocalizationTests {
    private static let catalogs = [
        "Memry/Resources/Localizable.xcstrings",
        "Memry/Resources/InfoPlist.xcstrings",
        "Memry/Resources/AppShortcuts.xcstrings",
        "MemryWidgets/Localizable.xcstrings",
        "MemryShare/Localizable.xcstrings"
    ]

    @Test("each picker language resolves to its own localization", arguments: Languages.all)
    func resolves(code: String) {
        let resolved = Bundle.preferredLocalizations(from: Bundle.main.localizations, forPreferences: [code]).first
        #expect(resolved == Self.appleID(code))
    }

    @Test("each catalog translates every string into every picker language", arguments: catalogs)
    func complete(catalog: String) throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent(catalog)
        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any]
        let strings = try #require(json?["strings"] as? [String: [String: Any]])
        #expect(!strings.isEmpty)
        for code in Languages.all where code != "en" {
            let language = Self.appleID(code)
            let missing = strings.filter { _, entry in
                guard entry["shouldTranslate"] as? Bool != false else { return false }
                let localizations = entry["localizations"] as? [String: Any]
                return localizations?[language] == nil
            }
            #expect(missing.keys.sorted() == [], "\(language) misses \(missing.count) in \(catalog)")
        }
    }

    @Test("a picked language shows translated text")
    func translated() throws {
        let path = try #require(Bundle.main.path(forResource: "de", ofType: "lproj"))
        let german = try #require(Bundle(path: path))
        let key = "Shared with your other devices."
        #expect(german.localizedString(forKey: key, value: nil, table: nil) != key)
    }

    /// Desktop's codes, as the synced setting stores them, to the app's localizations.
    private static func appleID(_ code: String) -> String {
        ["no": "nb", "zh-CN": "zh-Hans", "zh-TW": "zh-Hant"][code] ?? code
    }
}
