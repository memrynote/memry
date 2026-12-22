import SwiftUI
import Testing
import UIKit

@testable import Memry

@Suite("Icon color tokens mirror @memry/contracts/icon-colors and pass WCAG AA")
struct IconColorTokensTests {
    private static func hexString(_ rgb: AdaptiveColor.RGB) -> String {
        let r = Int((rgb.red * 255).rounded())
        let g = Int((rgb.green * 255).rounded())
        let b = Int((rgb.blue * 255).rounded())
        return String(format: "#%02X%02X%02X", r, g, b)
    }

    @Test func eighteen_swatches_in_three_rows_of_six() {
        #expect(Tokens.IconColor.allCases.count == 18)
        #expect(Tokens.IconColor.rows.count == 3)
        #expect(Tokens.IconColor.rows.allSatisfy { $0.count == 6 })
        let flattened = Tokens.IconColor.rows.flatMap { $0 }.map(\.rawValue)
        #expect(flattened == [
            "default", "coral", "pink", "orchid", "purple", "indigo",
            "cobalt", "blue", "sky", "cyan", "teal", "emerald",
            "green", "lime", "yellow", "amber", "orange", "red",
        ])
    }

    @Test func hex_parity_with_contracts_palette() {
        let expected: [(Tokens.IconColor, lightBg: String, lightBorder: String, lightFg: String,
                        darkBg: String, darkBorder: String, darkFg: String)] = [
            (.default, "#EFEFEE", "#D8D8D4", "#52514E", "#2A2A28", "#3E3E3B", "#C8C6C1"),
            (.coral, "#FFE8E5", "#F9B7B0", "#B02F27", "#3B2220", "#663430", "#FCA59D"),
            (.pink, "#FFE7F1", "#F7B4D0", "#AD2660", "#3A202B", "#663149", "#F9A8CB"),
            (.orchid, "#F8E8FF", "#E4B5FA", "#8528AD", "#34203C", "#5A316B", "#E3A8FA"),
            (.purple, "#F0E9FF", "#D2BCFA", "#652EB3", "#2C213D", "#4D3670", "#CCB0FA"),
            (.indigo, "#EAEBFF", "#BFC2FA", "#3E3EB0", "#23243F", "#3D4073", "#B2B5FA"),
            (.cobalt, "#E6EEFF", "#B3CBFA", "#274CAD", "#1E283E", "#344873", "#A2C0FA"),
            (.blue, "#E3F1FF", "#A8D2FA", "#1A59A3", "#1C2B3C", "#2E4C6E", "#96C9FA"),
            (.sky, "#DFF4FF", "#99DBFA", "#0E618A", "#1A2D3A", "#2B5069", "#8AD4FA"),
            (.cyan, "#DCF7FA", "#8EE0EB", "#0B6774", "#182F33", "#29545C", "#7CE0EC"),
            (.teal, "#DCF7F0", "#8FE0CC", "#0F6954", "#18302B", "#29574D", "#7EE2CA"),
            (.emerald, "#DFF7E9", "#96DFB5", "#156A3B", "#1A3023", "#2D573E", "#86E2AD"),
            (.green, "#E6F7DE", "#A7DF8F", "#286A17", "#20301B", "#38572D", "#9BE282"),
            (.lime, "#EFF7D6", "#C6DF77", "#48640C", "#292F17", "#495426", "#C7E272"),
            (.yellow, "#FFF6D1", "#F5DA6B", "#7A5900", "#332D15", "#5E5122", "#F5D66B"),
            (.amber, "#FFF0D6", "#F7C97A", "#8C4C06", "#362917", "#634824", "#F7C374"),
            (.orange, "#FFEDE0", "#F7BC91", "#A63E12", "#38251A", "#663F29", "#F9B080"),
            (.red, "#FFE5E7", "#F7A9B0", "#B02434", "#392023", "#663138", "#FA9FA8"),
        ]
        for row in expected {
            let tone = row.0.tone
            #expect(Self.hexString(tone.bg.light) == row.lightBg, "light bg for \(row.0)")
            #expect(Self.hexString(tone.border.light) == row.lightBorder, "light border for \(row.0)")
            #expect(Self.hexString(tone.fg.light) == row.lightFg, "light fg for \(row.0)")
            #expect(Self.hexString(tone.bg.dark) == row.darkBg, "dark bg for \(row.0)")
            #expect(Self.hexString(tone.border.dark) == row.darkBorder, "dark border for \(row.0)")
            #expect(Self.hexString(tone.fg.dark) == row.darkFg, "dark fg for \(row.0)")
            #expect(Self.hexString(tone.swatchCheck.light) == "#1F1E1C")
            #expect(Self.hexString(tone.swatchCheck.dark) == "#F5F4F0")
        }
    }

    @Test func every_swatch_meets_wcag_aa_contrast_in_light_and_dark() {
        for swatch in Tokens.IconColor.allCases {
            let tone = swatch.tone
            let lightRatio = AdaptiveColor.RGB.contrast(tone.fg.light, tone.bg.light)
            let darkRatio = AdaptiveColor.RGB.contrast(tone.fg.dark, tone.bg.dark)
            #expect(lightRatio >= 4.5, "\(swatch.rawValue) light contrast \(lightRatio) < 4.5")
            #expect(darkRatio >= 4.5, "\(swatch.rawValue) dark contrast \(darkRatio) < 4.5")
        }
    }

    @Test func normalize_and_resolve_follow_contracts_rules() {
        #expect(Tokens.IconColor.normalize(nil) == nil)
        #expect(Tokens.IconColor.normalize("") == nil)
        #expect(Tokens.IconColor.normalize("default") == nil)
        #expect(Tokens.IconColor.normalize("future-swatch") == nil)
        #expect(Tokens.IconColor.normalize("coral") == .coral)
        #expect(Tokens.IconColor.resolve(nil) == .default)
        #expect(Tokens.IconColor.resolve("future-swatch") == .default)
        #expect(Tokens.IconColor.resolve("teal") == .teal)
        #expect(Tokens.IconColor.default.storedValue == nil)
        #expect(Tokens.IconColor.coral.storedValue == "coral")
    }

    @Test func hugeicons_catalog_loads_and_searches() {
        #expect(HugeIconCatalog.allNames().count > 1000)
        #expect(HugeIconCatalog.hasIcon(named: "Book01Icon"))
        #expect(HugeIconCatalog.hasIcon(named: "Folder01Icon"))
        #expect(HugeIconCatalog.hasIcon(named: "StarIcon"))
        #expect(!HugeIconCatalog.hasIcon(named: "DoesNotExistIcon"))
        #expect(HugeIconCatalog.search("book").contains("Book01Icon"))
        #expect(HugeIconCatalog.displayName("Book01Icon") == "Book 01")
    }
}
