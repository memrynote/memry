import Foundation

// App-only: unlike `Tokens.swift`, this file is in no extension's exception
// set, so the colour names stay out of the widget and share catalogs.
extension Tokens {
    /// The localized name of a colour key: `Content.names` and its `default`,
    /// `Palette.names`, `AccentColor.presets`, `ProjectPalette.swatches` and
    /// `Calendar.eventColors` (case-insensitive). The key itself stays the
    /// persisted and identifier value. Any other key, such as an older
    /// calendar row's hex, shows as is with its first letter uppercased. One
    /// arm per key, so no table of looked-up names is built per call.
    static func colorDisplayName(_ key: String) -> String { // swiftlint:disable:this cyclomatic_complexity
        switch key.lowercased() {
        case "default": String(localized: "Default")
        case "gray": String(localized: "Gray", comment: "Colour name")
        case "brown": String(localized: "Brown", comment: "Colour name")
        case "red": String(localized: "Red", comment: "Colour name")
        case "orange": String(localized: "Orange", comment: "Colour name")
        case "yellow": String(localized: "Yellow", comment: "Colour name")
        case "green": String(localized: "Green", comment: "Colour name")
        case "blue": String(localized: "Blue", comment: "Colour name")
        case "purple": String(localized: "Purple", comment: "Colour name")
        case "pink": String(localized: "Pink", comment: "Colour name")
        case "rose": String(localized: "Rose", comment: "Colour name")
        case "coral": String(localized: "Coral", comment: "Colour name")
        case "tangerine": String(localized: "Tangerine", comment: "Colour name")
        case "amber": String(localized: "Amber", comment: "Colour name")
        case "lemon": String(localized: "Lemon", comment: "Colour name")
        case "sage": String(localized: "Sage", comment: "Colour name")
        case "emerald": String(localized: "Emerald", comment: "Colour name")
        case "mint": String(localized: "Mint", comment: "Colour name")
        case "teal": String(localized: "Teal", comment: "Colour name")
        case "cyan": String(localized: "Cyan", comment: "Colour name")
        case "sky": String(localized: "Sky", comment: "Colour name")
        case "cobalt": String(localized: "Cobalt", comment: "Colour name")
        case "indigo": String(localized: "Indigo", comment: "Colour name")
        case "violet": String(localized: "Violet", comment: "Colour name")
        case "plum": String(localized: "Plum", comment: "Colour name")
        case "magenta": String(localized: "Magenta", comment: "Colour name")
        case "slate": String(localized: "Slate", comment: "Colour name")
        case "sand": String(localized: "Sand", comment: "Colour name")
        case "stone": String(localized: "Stone", comment: "Colour name")
        case "mauve": String(localized: "Mauve", comment: "Colour name")
        case "tomato": String(localized: "Tomato", comment: "Colour name")
        case "flamingo": String(localized: "Flamingo", comment: "Colour name")
        case "banana": String(localized: "Banana", comment: "Colour name")
        case "basil": String(localized: "Basil", comment: "Colour name")
        case "peacock": String(localized: "Peacock", comment: "Colour name")
        case "blueberry": String(localized: "Blueberry", comment: "Colour name")
        case "lavender": String(localized: "Lavender", comment: "Colour name")
        case "grape": String(localized: "Grape", comment: "Colour name")
        case "graphite": String(localized: "Graphite", comment: "Colour name")
        default: key.prefix(1).uppercased() + key.dropFirst()
        }
    }
}
