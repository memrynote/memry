import Testing

@testable import Memry

// #6667. A save's toast showed at Save, under the closing sheet, and its 4 s
// ran out there when the dismiss was slow. The toast owner shows a held
// receipt only once the sheet is gone, and has no way to show one sooner.
// Time is a recorded sleep, never the wall clock.

@MainActor
@Suite("Capture toast")
struct CaptureToastStateTests {
    private let saved = CaptureReceipt(kind: .note, id: "note-1", message: "Saved as new note")
    private let later = CaptureReceipt(kind: .inbox, id: "inbox-1", message: "Added to Inbox")

    @Test func a_save_under_a_sheet_shows_only_once_the_sheet_is_gone() async {
        let toast = CaptureToastState<CaptureReceipt>()
        toast.hold(saved)
        #expect(toast.receipt == nil)

        // However long the dismiss takes, none of the toast's time runs under the sheet.
        await toast.expire { _ in Issue.record("the toast's time ran under the sheet") }
        #expect(toast.receipt == nil)

        toast.sheetGone()
        #expect(toast.receipt == saved)
    }

    @Test func a_shown_toast_clears_after_its_lifetime() async {
        let toast = CaptureToastState<CaptureReceipt>()
        toast.hold(saved)
        toast.sheetGone()

        var slept: [Duration] = []
        await toast.expire { slept.append($0) }

        #expect(slept == [.seconds(4)])
        #expect(toast.receipt == nil)
    }

    @Test func a_sheet_closed_without_a_save_shows_nothing() {
        let toast = CaptureToastState<CaptureReceipt>()
        toast.sheetGone()
        #expect(toast.receipt == nil)
    }

    @Test func a_newer_receipt_outlives_the_cancelled_wait() async {
        let toast = CaptureToastState<CaptureReceipt>()
        toast.hold(saved)
        toast.sheetGone()
        await toast.expire { _ in throw CancellationError() }
        #expect(toast.receipt == saved)
    }

    @Test func the_lifetime_clears_only_the_receipt_it_timed() async {
        let toast = CaptureToastState<CaptureReceipt>()
        toast.hold(saved)
        toast.sheetGone()
        await toast.expire { _ in
            toast.hold(later)
            toast.sheetGone()
        }
        #expect(toast.receipt == later)
    }
}
