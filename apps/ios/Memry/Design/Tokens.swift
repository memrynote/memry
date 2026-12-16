import SwiftUI
import Synchronization
import UIKit

// T160. The iOS implementation of `DESIGN.md`.
//
// **This file mirrors a system, not a stylesheet.** `DESIGN.md` is the
// authority; `apps/desktop` is its current reference implementation, and
// "reference does not mean pixel copy". So what crosses from desktop is the
// *meaning* — canvas, text ramp, line, tint, radius role, motion step — and
// the representation is native: adaptive `UIColor`, Dynamic Type text styles,
// point spacing. No CSS string and no Tailwind value is transcribed here.
//
// **Everything a user reads is verified, not asserted.** Each colour is
// declared once per interface style, and `DesignTokensTests` computes the real
// WCAG 2.1 contrast ratio of every text role against every surface role in
// both styles. A quiet-looking grey that fails 4.5:1 fails the suite —
// `DESIGN.md` rejects "tiny low-contrast metadata added for visual quietness"
// and FR-077 requires AA.
//
// **There is no fixed point size in this file.** Every type role is a
// `Font.TextStyle`, so Dynamic Type works without a caller opting in, and a
// role that stopped scaling would fail the suite.
//
// **Nothing here reads an accessibility preference.** Reduce-motion and
// reduce-transparency are *decisions*, not values, and they are taken at the
// modifier in `Modifiers.swift` on every evaluation — a preference read once
// into a stored token would render yesterday's answer to a setting the user
// can change while the app is running.
//
// **Direction never appears.** There is no leading or trailing token because
// there is no physical one to replace: SwiftUI's `.leading`/`.trailing` are
// already logical, and a `left`/`right` value has no way into the system.

/// One colour, declared once per interface style.
///
/// Two literals rather than one dynamic blob, because the two are what a test
/// can read. `uiColor` is the single construction the app uses, so a build
/// that lost its dark answer loses it for the suite too.
struct AdaptiveColor: Sendable, Equatable {
    /// A colour component triple in the extended sRGB space, plus the two
    /// pieces of WCAG 2.1 arithmetic that decide whether it may carry text.
    struct RGB: Sendable, Equatable {
        let red: Double
        let green: Double
        let blue: Double

        init(hex: UInt32) {
            red = Double((hex >> 16) & 0xFF) / 255
            green = Double((hex >> 8) & 0xFF) / 255
            blue = Double(hex & 0xFF) / 255
        }

        init(red: Double, green: Double, blue: Double) {
            self.red = red
            self.green = green
            self.blue = blue
        }

        /// WCAG 2.1 relative luminance.
        var relativeLuminance: Double {
            func channel(_ value: Double) -> Double {
                value <= 0.039_28 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
            }
            return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
        }

        var uiColor: UIColor { UIColor(red: red, green: green, blue: blue, alpha: 1) }

        /// WCAG 2.1 contrast ratio. Symmetric, so the argument order of a
        /// foreground and a background does not change the answer.
        static func contrast(_ one: RGB, _ other: RGB) -> Double {
            let first = one.relativeLuminance
            let second = other.relativeLuminance
            return (max(first, second) + 0.05) / (min(first, second) + 0.05)
        }
    }

    let light: RGB
    let dark: RGB

    init(light: UInt32, dark: UInt32) {
        self.light = RGB(hex: light)
        self.dark = RGB(hex: dark)
    }

    /// The dynamic colour every view ends up drawing with.
    ///
    /// Resolved by the system per trait collection, which is what makes a
    /// theme change mid-session correct rather than stale.
    var uiColor: UIColor {
        let lightColor = light.uiColor
        let darkColor = dark.uiColor
        return UIColor { $0.userInterfaceStyle == .dark ? darkColor : lightColor }
    }

    var color: Color { Color(uiColor) }

    func rgb(for style: UIUserInterfaceStyle) -> RGB { style == .dark ? dark : light }
}

/// One typographic role: a Dynamic Type step, a family character, a weight.
///
/// The step is stored as a closed `Ramp` rather than as a `Font.TextStyle`
/// because the two switches below must stay in lock-step, and an enum this
/// file owns makes that a compiler obligation instead of a convention.
struct TypeRole: Sendable, Equatable {
    /// The Dynamic Type steps Memry uses on iOS. Closed on purpose: a screen
    /// that wants a size not on this list is asking for a design decision, not
    /// for a number.
    enum Ramp: Sendable, CaseIterable, Equatable {
        /// The one dominant read on a screen. `DESIGN.md`: "one dominant read".
        case screenTitle
        /// A note body's own level-one heading.
        ///
        /// Below `screenTitle` on purpose: the note **title** is the dominant
        /// read on a note screen, and a body heading that matched it would
        /// give the screen two. Added for the six editor heading levels
        /// (`DESIGN.md` "Notes and editor").
        case documentTitle
        /// A structural heading inside a screen.
        case sectionTitle
        /// The step between `sectionTitle` and `heading`, which the six
        /// editor heading levels need and no chrome surface did.
        case subsectionTitle
        /// The heading of a grouped block, a notice, a card.
        case heading
        /// Ordinary body copy and controls.
        case body
        /// Supporting copy that sits under the body.
        case supporting
        /// A field label, a counter, a row's secondary line.
        case label
        /// Metadata, codes, and dense numeric readouts.
        case caption
        /// The densest read: a time grid's hour labels, a calendar chip's time
        /// and a week strip's weekday letters (spec 007 CL020; Paper 11px).
        case micro

        var textStyle: Font.TextStyle {
            switch self {
            case .screenTitle: .largeTitle
            case .documentTitle: .title
            case .sectionTitle: .title2
            case .subsectionTitle: .title3
            case .heading: .headline
            case .body: .body
            case .supporting: .subheadline
            case .label: .callout
            case .caption: .footnote
            case .micro: .caption2
            }
        }

        /// The same step in UIKit's vocabulary. UIKit is where the scaling is
        /// observable, so this is the half the Dynamic Type test measures.
        var uiTextStyle: UIFont.TextStyle {
            switch self {
            case .screenTitle: .largeTitle
            case .documentTitle: .title1
            case .sectionTitle: .title2
            case .subsectionTitle: .title3
            case .heading: .headline
            case .body: .body
            case .supporting: .subheadline
            case .label: .callout
            case .caption: .footnote
            case .micro: .caption2
            }
        }
    }

    let ramp: Ramp
    let design: Font.Design
    let weight: Font.Weight

    init(_ ramp: Ramp, design: Font.Design = .default, weight: Font.Weight = .regular) {
        self.ramp = ramp
        self.design = design
        self.weight = weight
    }

    /// The only way a view gets a font out of this file. No `Font.system(size:)`
    /// appears anywhere in `Memry/Design`, so nothing here can stop scaling.
    var font: Font { .system(ramp.textStyle, design: design).weight(weight) }
}

/// The tokens. Names follow `DESIGN.md` §"Mobile implementation API", which
/// fixes the mobile vocabulary as `Canvas`, `Text`, `Line`, `Interaction` and
/// `Tint`.
enum Tokens {
    // MARK: Canvas and surfaces

    /// `DESIGN.md` §"Themes and semantic color". iOS ships the **default**
    /// theme pair — "White, default" in light, "Dark" in dark. The paper theme
    /// is a stored user choice and there is no settings surface on iOS yet, so
    /// a third palette here would be a control nobody can reach.
    enum Canvas {
        /// `--background`. One continuous canvas before a collection of cards.
        static let background = AdaptiveColor(light: 0xFF_FF_FF, dark: 0x12_12_12)
        /// `--surface`. Secondary panels and grouped blocks.
        static let surface = AdaptiveColor(light: 0xF7_F6_F3, dark: 0x20_20_20)
        /// `--surface-active`. Pressed, selected-neutral, grouped settings.
        static let surfaceActive = AdaptiveColor(light: 0xEF_EE_EA, dark: 0x2A_2A_2A)
    }

    // MARK: Text

    /// The three-step ink ramp. Every one of them meets 4.5:1 against every
    /// surface above, in both styles — see `DesignTokensTests`.
    enum Text {
        /// `--text-primary`. The main read.
        static let primary = AdaptiveColor(light: 0x37_35_2F, dark: 0xBC_BA_B6)
        /// `--text-secondary`. Supporting content.
        static let secondary = AdaptiveColor(light: 0x62_5F_59, dark: 0xA5_A2_9D)
        /// `--text-tertiary`. Metadata and inactive icons.
        static let tertiary = AdaptiveColor(light: 0x6F_6C_66, dark: 0x96_93_8D)
        /// Tint-derived ink, for a link inside running text.
        ///
        /// **Not `Tint.base`.** The accent is a fill at 2.80:1 on the light
        /// canvas and cannot carry text; a wiki link painted with it would be
        /// the accent failing AA on the one surface it is read on most. This
        /// is the same hue darkened until it clears 4.5:1, so a link still
        /// reads as Memry's orange rather than as the platform blue.
        ///
        /// Spec 006 F7: derived from the user's accent (`AccentColor.palette`);
        /// the default orange keeps `#B44309`.
        static var tint: AdaptiveColor { AccentRuntime.palette.ink }
    }

    // MARK: Boundaries

    enum Line {
        /// The ordinary one-point separator. Deliberately quiet: it groups,
        /// and the grouping is also carried by spacing, so WCAG 1.4.11 does
        /// not apply to it.
        static let border = AdaptiveColor(light: 0xE5_E3_DE, dark: 0x2E_2E_2E)
        /// The focus and validation boundary. This one **is** a state cue, so
        /// it clears 1.4.11's 3:1 against every surface — which is why it is
        /// ink-derived and not the tint. See the note on `Tint.base`.
        static let focus = AdaptiveColor(light: 0x6F_6C_66, dark: 0x96_93_8D)
        /// The selected row's edge (`SelectedRowFill`). A state cue too: the
        /// `surfaceActive` fill alone is about 1.16:1 on the canvas, so this
        /// edge carries the selection at 3:1 or more on every surface. The
        /// focus boundary's ink, which already clears that.
        static let selected = focus
    }

    // MARK: Semantic interaction

    enum Interaction {
        /// Red means destructive, failed, urgent, or overdue — never emphasis.
        static let destructive = AdaptiveColor(light: 0xA3_23_1C, dark: 0xFF_80_78)
        /// The fill of an ordinary primary action.
        ///
        /// Ink, not tint: `DESIGN.md` reserves tint-filled actions for
        /// "user-themed creation or commit moments" and says in as many words
        /// "do not make every primary button orange". It is also not the
        /// platform blue, which is neither of Memry's two answers.
        static let actionFill = AdaptiveColor(light: 0x37_35_2F, dark: 0xBC_BA_B6)
        /// The label on `actionFill`.
        static let actionForeground = AdaptiveColor(light: 0xFF_FF_FF, dark: 0x12_12_12)
    }

    // MARK: Accent

    enum Tint {
        /// The product accent. `DESIGN.md` fixes the default at `#f97316` and
        /// rejects both the landing terracotta `#ff671a` and the React Native
        /// shell's `#6366f1` drift. A user-chosen accent is a settings
        /// concern and has no source on iOS yet.
        ///
        /// **Fill only.** At 2.80:1 on the light canvas it cannot carry text
        /// or a focus boundary, which is why `Line.focus` exists.
        ///
        /// Spec 006 F7: the user's synced accent, `#f97316` until one is set.
        static var base: AdaptiveColor { AccentRuntime.palette.fill }
        /// The label on a tint fill. Ink rather than white: white on `#f97316`
        /// is 2.80:1 and fails AA.
        static var foreground: AdaptiveColor { AccentRuntime.palette.foreground }
    }

    // MARK: Spacing

    /// `DESIGN.md` §"Spacing and density": a shared 4pt base with an 8pt
    /// grouping rhythm. Every value below is a multiple of 4 and every value
    /// from `small` up is a multiple of 8; the suite holds that.
    enum Space {
        /// Inside a single label group — a glyph beside its text.
        static let tight: CGFloat = 4
        /// Between the two lines of one thought.
        static let small: CGFloat = 8
        /// Between sibling controls.
        static let medium: CGFloat = 12
        /// A block's internal padding.
        static let inset: CGFloat = 16
        /// Between sections of a screen.
        static let section: CGFloat = 24
        /// A screen's inline padding. `DESIGN.md`'s comfortable density puts
        /// page padding at 24–32pt inline; a reading and onboarding surface
        /// takes the comfortable end.
        static let screenInline: CGFloat = 24
        /// A screen's block padding.
        static let screenBlock: CGFloat = 32
    }

    // MARK: Radius

    /// `DESIGN.md` §"Surfaces, boundaries, and depth". Radius follows control
    /// size and grouping, not taste.
    enum Radius {
        /// Dense toolbar buttons, menu rows, small controls.
        static let small: CGFloat = 6
        /// Inputs, buttons, list rows, tabs, ordinary groups.
        static let control: CGFloat = 8
        /// Cards and medium panels.
        static let card: CGFloat = 12
        /// Large cards and composers.
        static let panel: CGFloat = 16
        /// A rare large dialog or onboarding container.
        static let container: CGFloat = 20
    }

    // MARK: Size

    enum Size {
        /// `DESIGN.md`: "Keep touch targets at least 44pt. Density may reduce
        /// visual padding, but not the hit area."
        static let minimumHitArea: CGFloat = 44
        /// A full-width action's resting height. Above the touch floor rather
        /// than at it: these are the one thing a setup screen is asking for,
        /// and they carry a 17pt label that Dynamic Type can grow past this,
        /// which is why callers set it as a minimum.
        static let actionHeight: CGFloat = 52
        /// The one-point boundary that `Line.border` paints.
        static let hairline: CGFloat = 1
        /// The resting height of a capsule property: a task's detail pills,
        /// the composer's chips, a filter preset. Visual only: each keeps a
        /// `minimumHitArea` frame around it, and Dynamic Type grows it.
        static let pill: CGFloat = 32
        /// A note cover's resting height. Tall enough to read as an image and
        /// short enough that the title stays the dominant read on the screen
        /// (`DESIGN.md`: "one dominant read").
        static let coverHeight: CGFloat = 160
        /// `DESIGN.md` › Tablet › Measures: the widest a note, a journal day,
        /// or a Settings page runs. A cap, never a minimum.
        static let reading: CGFloat = 720
        /// `DESIGN.md` › Tablet › Side rails: a side rail's width (the Day
        /// Panel, Journal's rail), desktop's default panel width. The rail
        /// reserves it; content never slides underneath.
        static let rail: CGFloat = 320
        /// The centred column sign-in, onboarding, and other forms sit in.
        static let form: CGFloat = 560
        /// `DESIGN.md` › Tablet › Search: the width of the search palette at
        /// regular width, and of the `⌘P` palette in the same family.
        static let palette: CGFloat = 600
    }

    // MARK: Motion

    /// `DESIGN.md` §"Motion and feedback". The five duration steps, as steps
    /// rather than as loose doubles, so a screen picks a documented one.
    enum Motion: Sendable, CaseIterable, Equatable {
        /// Pressed and micro-feedback.
        case instant
        /// Small control and selection changes.
        case fast
        /// Most entrances, exits, and reflow.
        case normal
        /// Sheets, panels, and larger movement.
        case slow
        /// Rare significant transitions.
        case deliberate

        var duration: Double {
            switch self {
            case .instant: 0.1
            case .fast: 0.15
            case .normal: 0.2
            case .slow: 0.3
            case .deliberate: 0.4
            }
        }
    }

    /// `--ease-out` for entrances, `--ease-in` for exits, `--ease-in-out` for
    /// movement.
    enum Curve: Sendable, CaseIterable, Equatable {
        case entering
        case leaving
        case moving
    }

    // MARK: Type roles

    /// `DESIGN.md` §Typography, mobile half: a working sans, a structural
    /// display, an editorial serif, and a mono.
    ///
    /// The families are the system's — SF for sans, New York for the serif, SF
    /// Mono for the mono — because `apps/ios` bundles no font files and the
    /// native answer to "respect Dynamic Type and platform text metrics" is
    /// the platform's own families, not a mechanically copied web stack.
    enum Typography {
        /// The one dominant read on a screen.
        static let screenTitle = TypeRole(.screenTitle, weight: .semibold)
        /// A structural heading inside a screen.
        static let sectionTitle = TypeRole(.sectionTitle, weight: .semibold)
        /// The heading of a notice or grouped block.
        static let heading = TypeRole(.heading, weight: .semibold)
        /// Ordinary body copy.
        static let body = TypeRole(.body)
        /// Supporting copy under the body.
        static let supporting = TypeRole(.supporting)
        /// A field label or a counter.
        static let label = TypeRole(.label, weight: .medium)
        /// Metadata.
        static let caption = TypeRole(.caption)
        /// Journal, reflective copy, selected content titles.
        static let editorial = TypeRole(.sectionTitle, design: .serif)
        /// The welcome screens' one dominant read. The editorial serif at the
        /// screen-title step, and the only place it is that large: `DESIGN.md`
        /// allows an editorial moment outside the working interface, and the
        /// two screens before sign-in are the whole of that moment.
        static let welcomeHeadline = TypeRole(.screenTitle, design: .serif)
        /// Recovery material, paths, tokens — anything the user must read
        /// character by character.
        static let recoveryMaterial = TypeRole(.body, design: .monospaced)
        /// An error code, a numeric readout, an aligned technical value.
        static let technicalCaption = TypeRole(.caption, design: .monospaced)

        /// The six heading levels a note body can hold.
        ///
        /// `DESIGN.md` "Notes and editor" gives the editor six levels at
        /// weight 600, descending from `1.875em` to `0.875em`. The body used
        /// to clamp them to three, which is the **content** losing structure
        /// to fit the ramp; the ramp extends instead. A level outside 1...6 is
        /// the document's problem, and the caller clamps it the way
        /// `extract_text` clamps its `#` run (chapter 12 §12.1.3).
        ///
        /// Six distinct Dynamic Type steps, so every level is visibly its own
        /// level and all six still scale. `DesignTokensTests` measures that
        /// they are six sizes and not five.
        ///
        /// Level five is the `label` step and **not** `body`: `.headline` and
        /// `.body` are both 17pt at the default category, so a level-four and
        /// a level-five heading would have rendered identically at the same
        /// weight — the clamp this task removed, reintroduced one level down.
        static let bodyHeadings: [TypeRole] = [
            TypeRole(.documentTitle, weight: .semibold),
            TypeRole(.sectionTitle, weight: .semibold),
            TypeRole(.subsectionTitle, weight: .semibold),
            TypeRole(.heading, weight: .semibold),
            TypeRole(.label, weight: .semibold),
            TypeRole(.supporting, weight: .semibold)
        ]

        /// The role for a heading level, clamped into 1...6.
        static func bodyHeading(level: Int) -> TypeRole {
            bodyHeadings[min(max(level, 1), bodyHeadings.count) - 1]
        }
    }

    // MARK: Note content colours

    /// The nine named colours a note's text and blocks can carry.
    ///
    /// **These are BlockNote's colour *names*, not BlockNote's hex values,
    /// and the difference is accessibility rather than taste.** BlockNote
    /// paints `gray` text as `#9b9a97`, which is 2.6:1 on white and fails
    /// FR-077 outright; four of its nine inks fail. `DESIGN.md` also says
    /// mobile preserves desktop's *roles* rather than copying its pixels. So
    /// each name maps onto an adaptive pair chosen to keep the hue
    /// recognisable and clear 4.5:1, and `DesignTokensTests` measures every
    /// ink against every fill in both interface styles.
    ///
    /// An unknown name answers `nil` rather than a guess: a colour a later
    /// schema adds should leave the text in the ordinary ink, not paint it
    /// something arbitrary.
    enum Content {
        /// A named text colour. `nil` for `default` and for any name this
        /// build does not know.
        static func ink(named name: String) -> AdaptiveColor? { inks[name] }

        /// A named block or cell background. `nil` for `default` and unknown.
        static func fill(named name: String) -> AdaptiveColor? { fills[name] }

        /// Every name this build knows, for the suite to enumerate.
        static let names = [
            "gray", "brown", "red", "orange", "yellow", "green", "blue", "purple", "pink"
        ]

        private static let inks: [String: AdaptiveColor] = [
            "gray": AdaptiveColor(light: 0x5F_5E_5B, dark: 0xA8_A6_A2),
            "brown": AdaptiveColor(light: 0x6B_4A_3A, dark: 0xCC_A4_8C),
            "red": AdaptiveColor(light: 0xB3_26_1E, dark: 0xFF_8A_80),
            "orange": AdaptiveColor(light: 0x8A_4D_00, dark: 0xE9_A2_4A),
            "yellow": AdaptiveColor(light: 0x6F_53_00, dark: 0xD4_B4_4A),
            "green": AdaptiveColor(light: 0x3D_5A_55, dark: 0x8F_BD_B4),
            "blue": AdaptiveColor(light: 0x0B_5E_86, dark: 0x6F_B8_D9),
            "purple": AdaptiveColor(light: 0x5B_3A_96, dark: 0xBC_A0_E8),
            "pink": AdaptiveColor(light: 0x97_14_5F, dark: 0xF0_93_C4)
        ]

        /// The light halves are BlockNote's own pale fills, which are quiet
        /// enough already; the dark halves are the same hues taken down far
        /// enough for the dark ink ramp to read on them.
        private static let fills: [String: AdaptiveColor] = [
            "gray": AdaptiveColor(light: 0xEB_EC_ED, dark: 0x2E_2E_30),
            "brown": AdaptiveColor(light: 0xE9_E5_E3, dark: 0x33_2A_25),
            "red": AdaptiveColor(light: 0xFB_E4_E4, dark: 0x3A_23_22),
            "orange": AdaptiveColor(light: 0xF6_E9_D9, dark: 0x35_29_1A),
            "yellow": AdaptiveColor(light: 0xFB_F3_DB, dark: 0x33_2C_18),
            "green": AdaptiveColor(light: 0xDD_ED_EA, dark: 0x1F_2E_2C),
            "blue": AdaptiveColor(light: 0xDD_EB_F1, dark: 0x1B_2B_33),
            "purple": AdaptiveColor(light: 0xEA_E4_F2, dark: 0x2B_23_36),
            "pink": AdaptiveColor(light: 0xF4_DF_EB, dark: 0x34_20_2B)
        ]
    }

    /// The tag and property-option palette, ported from
    /// `packages/contracts/src/tag-colors.ts` — the one palette every surface
    /// paints chips from, so a tag orange on desktop is orange here. One hex
    /// per name, used at `chipFillAlpha` as the fill and through `label(on:)`
    /// as the label.
    /// Task domain colour (desktop `--task-*`, `base.css:1631-1665` light and
    /// `:1903-1935` dark). Domain meaning only: priority, due state,
    /// completion, repeat and quick-add tokens. Every use pairs the colour with
    /// an icon or text (DESIGN.md: colour is never the only cue).
    enum Task {
        static let priorityUrgent = AdaptiveColor(light: 0xE7_14_14, dark: 0xEF_44_44)
        static let priorityHigh = AdaptiveColor(light: 0xC3_53_05, dark: 0xFB_92_3C)
        static let priorityMedium = AdaptiveColor(light: 0x73_73_7E, dark: 0xA0_A0_A8)
        static let priorityLow = AdaptiveColor(light: 0x50_50_5A, dark: 0x8A_8A_94)
        static let dueOverdue = AdaptiveColor(light: 0xDC_26_26, dark: 0xF8_71_71)
        static let dueToday = AdaptiveColor(light: 0xB4_5F_06, dark: 0xFB_BF_24)
        static let dueTomorrow = AdaptiveColor(light: 0x25_63_EB, dark: 0x60_A5_FA)
        static let dueUpcoming = AdaptiveColor(light: 0x4F_46_E5, dark: 0x81_8C_F8)
        static let complete = AdaptiveColor(light: 0x15_80_3D, dark: 0x4A_DE_80)
        static let progress = AdaptiveColor(light: 0x19_6C_F4, dark: 0x60_A5_FA)
        static let repeatMark = AdaptiveColor(light: 0x25_63_EB, dark: 0x60_A5_FA)
        static let star = AdaptiveColor(light: 0xB4_5F_06, dark: 0xFB_BF_24)
        static let tokenDate = AdaptiveColor(light: 0xB4_5F_06, dark: 0xFB_BF_24)
        static let tokenProject = AdaptiveColor(light: 0x25_63_EB, dark: 0x93_C5_FD)
        static let tokenTag = AdaptiveColor(light: 0x7C_3A_ED, dark: 0xA7_8B_FA)
        static let tokenNote = AdaptiveColor(light: 0x0B_81_77, dark: 0x2D_D4_BF)

        /// 0 none .. 4 urgent, desktop's `priorityConfig` colours.
        static func priority(_ value: Int64) -> AdaptiveColor {
            switch value {
            case 4: priorityUrgent
            case 3: priorityHigh
            case 2: priorityMedium
            default: priorityLow
            }
        }
    }

    /// Inbox capture types (spec 006 IB032): the glyph colours of Paper "Inbox
    /// iOS" artboard 01 in light, desktop's `TYPE_ICON_COLORS` dark shades
    /// (`components/inbox/inbox-type-icon.tsx`). Decorative only: every row
    /// also names its type to VoiceOver and in its meta line.
    enum Inbox {
        static let link = Task.dueUpcoming
        static let voice = Task.dueToday
        static let image = Task.complete
        static let note = AdaptiveColor(light: 0x6F_6C_66, dark: 0x96_93_8D)
        static let pdf = Task.dueOverdue
        static let social = AdaptiveColor(light: 0x03_69_A1, dark: 0x7D_D3_FC)
        static let video = AdaptiveColor(light: 0x02_84_C7, dark: 0x38_BD_F8)
        static let clip = AdaptiveColor(light: 0x7C_5C_C4, dark: 0xD8_B4_FE)
        static let reminder = Task.dueToday
        /// A stale row's amber age and the "fetching" line (Paper 01).
        static let stale = Task.dueToday
        /// Text laid over a link preview's image (Paper 10 `text-canvas`),
        /// read against the photo and its dark scrim in both styles.
        static let onImage = AdaptiveColor(light: 0xFF_FF_FF, dark: 0xFF_FF_FF)

        static func type(_ type: String) -> AdaptiveColor {
            switch type {
            case "link": link
            case "voice": voice
            case "image": image
            case "pdf": pdf
            case "social": social
            case "video": video
            case "clip": clip
            case "reminder": reminder
            default: note
            }
        }
    }

    enum Palette {
        static let chipFillAlpha = 0.12

        /// In the contract's order, which the default-colour hash indexes.
        static let names = [
            "rose", "coral", "tangerine", "amber", "lemon", "sage", "emerald",
            "mint", "teal", "cyan", "sky", "cobalt", "indigo", "violet",
            "plum", "magenta", "slate", "sand", "stone", "mauve"
        ]

        private static let hex: [String: UInt32] = [
            "rose": 0xE0_78_88, "coral": 0xD8_84_6C, "tangerine": 0xCC_94_56,
            "amber": 0xC4_A4_4E, "lemon": 0xB8_B4_4C, "sage": 0x7C_B8_6C,
            "emerald": 0x50_B8_88, "mint": 0x4C_C0_AC, "teal": 0x4A_B8_BE,
            "cyan": 0x52_AA_CC, "sky": 0x64_A0_D8, "cobalt": 0x74_8C_E0,
            "indigo": 0x8A_7C_D6, "violet": 0xA4_70_D0, "plum": 0xC0_6C_B0,
            "magenta": 0xD4_6C_96, "slate": 0x84_94_A8, "sand": 0xAD_A0_88,
            "stone": 0x94_94_90, "mauve": 0xA4_94_AA
        ]

        /// `getTagColors`: a palette name wins, a `#rrggbb` is used as-is,
        /// and anything else takes the colour the name hashes to.
        static func color(_ value: String?, tag: String? = nil) -> Color {
            if let value, let rgb = hex[value] { return rgbColor(rgb) }
            if let value, value.count == 7, value.hasPrefix("#"),
               let rgb = UInt32(value.dropFirst(), radix: 16) {
                return rgbColor(rgb)
            }
            if let tag { return rgbColor(hex[defaultName(for: tag)] ?? 0x94_94_90) }
            return rgbColor(0x94_94_90)
        }

        /// `defaultTagColorName`, byte for byte: JavaScript's `hash * 31 +
        /// charCodeAt` over UTF-16 units with 32-bit wrap, then
        /// `Math.abs(hash) % 20`, over the tag fold (protocol §13.7.7). Two
        /// devices that fold a name differently disagree about the colour of
        /// every tag nobody picked one for.
        static func defaultName(for tag: String) -> String {
            var hash: Int32 = 0
            for unit in fold(tag).utf16 {
                hash = hash &* 31 &+ Int32(unit)
            }
            let index = Int(Int64(hash).magnitude % UInt64(names.count))
            return names[index]
        }

        /// `foldTag` (`packages/shared/src/tag-fold.ts`): each scalar on its
        /// own, `İ` to `i`, `ς` to `σ`, a dot above after an `i` dropped, the
        /// rest lowercased. Pinned by `Tokens` colour literals shared with
        /// `tag-colors.test.ts`.
        private static func fold(_ tag: String) -> String {
            var out = ""
            var afterI = false
            for scalar in tag.unicodeScalars {
                if afterI && scalar == "\u{0307}" { continue }
                let folded: String
                switch scalar {
                case "\u{0130}": folded = "i"
                case "\u{03C2}": folded = "\u{03C3}"
                default: folded = String(scalar).lowercased()
                }
                out += folded
                afterI = folded == "i"
            }
            return out
        }

        private static func rgbColor(_ rgb: UInt32) -> Color {
            Color(
                red: Double((rgb >> 16) & 0xFF) / 255,
                green: Double((rgb >> 8) & 0xFF) / 255,
                blue: Double(rgb & 0xFF) / 255
            )
        }
    }

    /// Code token colours: shiki's `github-light` and `github-dark`, the two
    /// themes desktop's code blocks highlight with
    /// (`packages/editor-schema/src/code-block.ts`), so a code block reads the
    /// same on both surfaces.
    enum Code {
        static let keyword = AdaptiveColor(light: 0xD7_3A_49, dark: 0xF9_75_83)
        static let function = AdaptiveColor(light: 0x6F_42_C1, dark: 0xB3_92_F0)
        static let string = AdaptiveColor(light: 0x03_2F_62, dark: 0x9E_CB_FF)
        static let constant = AdaptiveColor(light: 0x00_5C_C5, dark: 0x79_B8_FF)
        static let variable = AdaptiveColor(light: 0xE3_62_09, dark: 0xFF_AB_70)
        static let comment = AdaptiveColor(light: 0x6A_73_7D, dark: 0x6A_73_7D)
        static let plain = AdaptiveColor(light: 0x24_29_2E, dark: 0xE1_E4_E8)
    }
}

extension Tokens {
    /// The localized name shown for a colour key from `Content.names`,
    /// `Palette.names` or `AccentColor.presets` (case-insensitive), or the
    /// content colours' `default`. The key itself stays the persisted and
    /// identifier value; an unknown key falls back to `key.capitalized`.
    static func colorDisplayName(_ key: String) -> String {
        colorDisplayNames()[key.lowercased()] ?? key.capitalized
    }

    private static func colorDisplayNames() -> [String: String] {
        [
            "default": String(localized: "Default"),
            "gray": String(localized: "Gray", comment: "Colour name"),
            "brown": String(localized: "Brown", comment: "Colour name"),
            "red": String(localized: "Red", comment: "Colour name"),
            "orange": String(localized: "Orange", comment: "Colour name"),
            "yellow": String(localized: "Yellow", comment: "Colour name"),
            "green": String(localized: "Green", comment: "Colour name"),
            "blue": String(localized: "Blue", comment: "Colour name"),
            "purple": String(localized: "Purple", comment: "Colour name"),
            "pink": String(localized: "Pink", comment: "Colour name"),
            "rose": String(localized: "Rose", comment: "Colour name"),
            "coral": String(localized: "Coral", comment: "Colour name"),
            "tangerine": String(localized: "Tangerine", comment: "Colour name"),
            "amber": String(localized: "Amber", comment: "Colour name"),
            "lemon": String(localized: "Lemon", comment: "Colour name"),
            "sage": String(localized: "Sage", comment: "Colour name"),
            "emerald": String(localized: "Emerald", comment: "Colour name"),
            "mint": String(localized: "Mint", comment: "Colour name"),
            "teal": String(localized: "Teal", comment: "Colour name"),
            "cyan": String(localized: "Cyan", comment: "Colour name"),
            "sky": String(localized: "Sky", comment: "Colour name"),
            "cobalt": String(localized: "Cobalt", comment: "Colour name"),
            "indigo": String(localized: "Indigo", comment: "Colour name"),
            "violet": String(localized: "Violet", comment: "Colour name"),
            "plum": String(localized: "Plum", comment: "Colour name"),
            "magenta": String(localized: "Magenta", comment: "Colour name"),
            "slate": String(localized: "Slate", comment: "Colour name"),
            "sand": String(localized: "Sand", comment: "Colour name"),
            "stone": String(localized: "Stone", comment: "Colour name"),
            "mauve": String(localized: "Mauve", comment: "Colour name")
        ]
    }
}

// The label a chip of a tag or option colour draws, desktop's
// `tagTextOnLight`. Beside `Tokens` rather than inside it so the palette's
// arithmetic does not crowd the token table.
extension Tokens.Palette {
    /// The label on a chip of `hue`. In light, the same hue and saturation
    /// darkened only as far as it takes to read at AA on the chip's own fill;
    /// in dark, the hue itself, which already reads. Any colour works, so a
    /// custom `#rrggbb` gets the same guarantee. Dots, swatches and fills keep
    /// the hue.
    static func label(on hue: Color) -> Color { Color(label(on: UIColor(hue))) }

    static func label(on hue: UIColor) -> UIColor {
        UIColor { traits in
            let resolved = hue.resolvedColor(with: traits)
            guard traits.userInterfaceStyle != .dark else { return resolved }
            var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
            resolved.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
            let clamp = { (value: CGFloat) in min(max(Double(value), 0), 1) }
            let ink = lightLabel(AdaptiveColor.RGB(red: clamp(red), green: clamp(green), blue: clamp(blue)))
            return UIColor(red: ink.red, green: ink.green, blue: ink.blue, alpha: alpha)
        }
    }

    /// The darkest light surface a chip sits on. A label that clears AA on
    /// the fill composited over it clears it on every lighter one.
    private static let lightChipBase = Tokens.Canvas.surfaceActive.light
    /// AA is 4.5:1; the margin matches desktop's `LIGHT_LABEL_CONTRAST`.
    private static let lightLabelContrast = 4.6

    private static func lightLabel(_ hue: AdaptiveColor.RGB) -> AdaptiveColor.RGB {
        let base = lightChipBase
        let mix = { (top: Double, under: Double) in top * chipFillAlpha + under * (1 - chipFillAlpha) }
        let fill = AdaptiveColor.RGB(
            red: mix(hue.red, base.red), green: mix(hue.green, base.green), blue: mix(hue.blue, base.blue)
        )
        guard AdaptiveColor.RGB.contrast(hue, fill) < lightLabelContrast else { return hue }
        let hsl = HSL(hue)
        // Contrast rises as lightness falls: the lightest shade that passes.
        var lower = 0.0
        var upper = hsl.lightness
        for _ in 0..<24 {
            let mid = (lower + upper) / 2
            if AdaptiveColor.RGB.contrast(hsl.with(lightness: mid), fill) >= lightLabelContrast {
                lower = mid
            } else {
                upper = mid
            }
        }
        return hsl.with(lightness: lower)
    }

    private struct HSL {
        let hue: Double
        let saturation: Double
        let lightness: Double

        init(_ color: AdaptiveColor.RGB) {
            let high = max(color.red, color.green, color.blue)
            let low = min(color.red, color.green, color.blue)
            lightness = (high + low) / 2
            guard high > low else {
                hue = 0
                saturation = 0
                return
            }
            let delta = high - low
            saturation = lightness > 0.5 ? delta / (2 - high - low) : delta / (high + low)
            let sector: Double
            if high == color.red {
                sector = (color.green - color.blue) / delta + (color.green < color.blue ? 6 : 0)
            } else if high == color.green {
                sector = (color.blue - color.red) / delta + 2
            } else {
                sector = (color.red - color.green) / delta + 4
            }
            hue = sector / 6
        }

        func with(lightness value: Double) -> AdaptiveColor.RGB {
            let upper = value < 0.5 ? value * (1 + saturation) : value + saturation - value * saturation
            let lower = 2 * value - upper
            func channel(_ offset: Double) -> Double {
                let turn = offset < 0 ? offset + 1 : offset > 1 ? offset - 1 : offset
                if turn < 1 / 6 { return lower + (upper - lower) * 6 * turn }
                if turn < 1 / 2 { return upper }
                if turn < 2 / 3 { return lower + (upper - lower) * (2 / 3 - turn) * 6 }
                return lower
            }
            return AdaptiveColor.RGB(red: channel(hue + 1 / 3), green: channel(hue), blue: channel(hue - 1 / 3))
        }
    }
}

// Spec 006 F7. The user's accent and the two inks derived from it. Here, not
// in `Accent.swift`, because every target that draws with `Tokens` (the Share
// extension included) needs the runtime value; the app sets it.

enum AccentColor {
    static let defaultHex = "#f97316"

    /// Desktop `appearance-section.tsx` presets, in its order.
    static let presets: [(name: String, hex: String)] = [
        ("Indigo", "#6366f1"), ("Amber", "#f59e0b"), ("Emerald", "#10b981"), ("Red", "#ef4444"),
        ("Violet", "#8b5cf6"), ("Cyan", "#06b6d4"), ("Pink", "#ec4899"), ("Orange", "#f97316")
    ]

    /// `#rrggbb`, lowercased, or `nil` for anything else.
    static func normalized(_ value: String) -> String? {
        var text = value.trimmingCharacters(in: .whitespaces).lowercased()
        if !text.hasPrefix("#") { text = "#" + text }
        guard text.count == 7, UInt32(text.dropFirst(), radix: 16) != nil else { return nil }
        return text
    }

    static func rgb(_ hex: String) -> UInt32 {
        normalized(hex).flatMap { UInt32($0.dropFirst(), radix: 16) } ?? 0xF9_73_16
    }

    static func hex(of color: Color) -> String? {
        let resolved = color.resolve(in: EnvironmentValues())
        let clamp = { (value: Float) in UInt32(max(0, min(255, (value * 255).rounded()))) }
        let rgb = clamp(resolved.red) << 16 | clamp(resolved.green) << 8 | clamp(resolved.blue)
        return String(format: "#%06x", rgb)
    }

    /// The tint and its two inks.
    struct Palette: Sendable, Equatable {
        let fill: AdaptiveColor
        let ink: AdaptiveColor
        let foreground: AdaptiveColor
    }

    static func palette(for hex: String) -> Palette {
        let value = rgb(hex)
        if value == 0xF9_73_16 {
            return Palette(
                fill: AdaptiveColor(light: value, dark: value),
                ink: AdaptiveColor(light: 0xB4_43_09, dark: 0xF4_A2_62),
                foreground: AdaptiveColor(light: 0x1A_1A_1A, dark: 0x1A_1A_1A)
            )
        }
        let light = shade(value, toward: 0x00_00_00, against: 0xFF_FF_FF)
        let dark = shade(value, toward: 0xFF_FF_FF, against: 0x12_12_12)
        let onFill: UInt32 = contrast(value, 0x1A_1A_1A) >= contrast(value, 0xFF_FF_FF) ? 0x1A_1A_1A : 0xFF_FF_FF
        return Palette(
            fill: AdaptiveColor(light: value, dark: value),
            ink: AdaptiveColor(light: light, dark: dark),
            foreground: AdaptiveColor(light: onFill, dark: onFill)
        )
    }

    static func contrast(_ one: UInt32, _ other: UInt32) -> Double {
        AdaptiveColor.RGB.contrast(AdaptiveColor.RGB(hex: one), AdaptiveColor.RGB(hex: other))
    }

    /// Mixes `color` toward `target` in 5 % steps until it clears 4.5:1 on
    /// `surface` (with margin for the other surfaces of that style).
    static func shade(_ color: UInt32, toward target: UInt32, against surface: UInt32) -> UInt32 {
        var step = 0.0
        var mixed = color
        while contrast(mixed, surface) < 4.8, step < 1 {
            step += 0.05
            mixed = mix(color, target, step)
        }
        return mixed
    }

    private static func mix(_ a: UInt32, _ b: UInt32, _ t: Double) -> UInt32 {
        func channel(_ shift: UInt32) -> UInt32 {
            let x = Double((a >> shift) & 0xFF), y = Double((b >> shift) & 0xFF)
            return UInt32((x + (y - x) * t).rounded()) << shift
        }
        return channel(16) | channel(8) | channel(0)
    }
}

/// The accent the tokens read. Written by `AppearanceState`, read at render.
enum AccentRuntime {
    private static let current = Mutex(AccentColor.palette(for: AccentColor.defaultHex))
    static var palette: AccentColor.Palette { current.withLock { $0 } }
    static func set(_ palette: AccentColor.Palette) { current.withLock { $0 = palette } }
}
