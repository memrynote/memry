import Foundation
import Testing

@testable import Memry

@Suite("LensTextFormatter")
struct LensTextFormatterTests {
    @Test("blank and whitespace-only inputs produce empty result")
    func blankInputsProduceEmpty() {
        for input in ["", "   ", "\n\n\r\n\t  ", "\u{2028}\u{2029}   "] {
            let result = LensTextFormatter.format(input)
            #expect(result == .empty)
            #expect(result.isEmpty)
            #expect(result.plainText.isEmpty)
            #expect(result.paragraphs.isEmpty)
        }
    }

    @Test("normalizes line endings, strips spaces, and collapses excessive blank lines")
    func normalizesLineEndingsAndBlankLines() {
        let raw = "  \r\n\r\n  First line   \r\n  second line\t \r\n\r\n\r\n\r\nThird line   \r  fourth line  \r\n\n"
        let result = LensTextFormatter.format(raw)

        #expect(result.paragraphs == [
            "First line second line",
            "Third line fourth line"
        ])
        #expect(result.plainText == "First line second line\n\nThird line fourth line")
    }

    @Test("unwraps soft-wrapped prose without splitting mid-sentence wraps")
    func unwrapsSoftWrappedProse() {
        let raw = """
        The quick brown fox
        jumps over the lazy dog.

        We met with Sarah in
        Berlin on Tuesday.
        """
        let result = LensTextFormatter.format(raw)

        #expect(result.paragraphs == [
            "The quick brown fox jumps over the lazy dog.",
            "We met with Sarah in Berlin on Tuesday."
        ])
        #expect(
            result.plainText
                == "The quick brown fox jumps over the lazy dog.\n\nWe met with Sarah in Berlin on Tuesday."
        )
    }

    @Test("preserves bullet and numbered list items and unwraps wrapped item continuations")
    func preservesBulletAndNumberedLists() {
        let raw = """
        - Buy organic apples from the
        farmers market on Saturday
        - Call Alex
        * Review release notes
        • Confirm device backups

        1. First step
        2. Second step
        3) Third step
        """
        let result = LensTextFormatter.format(raw)

        #expect(result.paragraphs == [
            "- Buy organic apples from the farmers market on Saturday",
            "- Call Alex",
            "* Review release notes",
            "• Confirm device backups",
            "1. First step",
            "2. Second step",
            "3) Third step"
        ])
        #expect(result.plainText == result.paragraphs.joined(separator: "\n"))
    }

    @Test("starts a new paragraph after a short list item when a full sentence follows")
    func separatesParagraphFollowingShortListItem() {
        let raw = """
        - Milk
        - Eggs
        Remember to check expiration dates before checkout.
        """
        let result = LensTextFormatter.format(raw)

        #expect(result.paragraphs == [
            "- Milk",
            "- Eggs",
            "Remember to check expiration dates before checkout."
        ])
        #expect(
            result.plainText == "- Milk\n- Eggs\n\nRemember to check expiration dates before checkout."
        )
    }

    @Test("preserves markdown, title-case, all-caps, and colon heading lines")
    func preservesHeadingLikeLines() {
        let raw = """
        # Quarterly Plan
        Meeting Notes
        We discussed the launch timeline and
        agreed to ship next week.

        ACTION ITEMS:
        - Finish scanner unit tests
        - Verify simulator fallback
        """
        let result = LensTextFormatter.format(raw)

        #expect(result.paragraphs == [
            "# Quarterly Plan",
            "Meeting Notes",
            "We discussed the launch timeline and agreed to ship next week.",
            "ACTION ITEMS:",
            "- Finish scanner unit tests",
            "- Verify simulator fallback"
        ])
    }

    @Test("preserves CJK without stray ASCII spaces on soft wraps")
    func preservesCJKText() {
        let raw = """
        今日は良い
        天気ですね。

        次の段落は
        ここからです。
        """
        let result = LensTextFormatter.format(raw)

        #expect(result.paragraphs == [
            "今日は良い天気ですね。",
            "次の段落はここからです。"
        ])
        #expect(result.plainText == "今日は良い天気ですね。\n\n次の段落はここからです。")
    }

    @Test("preserves RTL and accented multilingual text intact")
    func preservesRTLAndAccentedText() {
        let raw = """
        مرحبا بالعالم
        هذا نص تجريبي

        Şehirdeki kafede çay içtik
        ve notları düzenledik.
        """
        let result = LensTextFormatter.format(raw)

        #expect(result.paragraphs == [
            "مرحبا بالعالم هذا نص تجريبي",
            "Şehirdeki kafede çay içtik ve notları düzenledik."
        ])
    }

    @Test("combines multiple captured chunks while dropping empty ones")
    func formatsMultipleChunks() {
        let result = LensTextFormatter.format(chunks: [
            "  ",
            "First scanned\nparagraph.",
            "\n\t",
            "Second page\ncontent."
        ])

        #expect(result.paragraphs == [
            "First scanned paragraph.",
            "Second page content."
        ])
        #expect(result.plainText == "First scanned paragraph.\n\nSecond page content.")
    }

    @Test("caps oversized untrusted input at maxInputScalarCount on grapheme boundaries")
    func boundsOversizedInput() {
        let oversized = String(repeating: "a", count: LensTextFormatter.maxInputScalarCount + 5_000)
        let result = LensTextFormatter.format(oversized)

        #expect(result.paragraphs.count == 1)
        #expect(result.plainText.unicodeScalars.count == LensTextFormatter.maxInputScalarCount)
    }
}
