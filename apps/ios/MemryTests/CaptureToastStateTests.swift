import Testing

@testable import Memry

// #6667. A save's toast showed at Save, under the closing sheet, and its 4 s
// ran out there when the dismiss was slow. The toast owner shows a receipt
// saved under a sheet only once the sheet is gone, and one saved with no
// sheet up at once. Time is a recorded sleep, never the wall clock.

@MainActor
@Suite("Capture toast")
struct CaptureToastStateTests {
    private let saved = CaptureReceipt(kind: .note, id: "note-1", message: "Saved as new note")
    private let later = CaptureReceipt(kind: .inbox, id: "inbox-1", message: "Added to Inbox")

    private func shown(_ receipt: CaptureReceipt) -> CaptureToastState<CaptureReceipt> {
        let toast = CaptureToastState<CaptureReceipt>()
        toast.sheetOpened()
        toast.hold(receipt)
        toast.sheetGone()
        return toast
    }

    @Test func a_save_under_a_sheet_shows_only_once_the_sheet_is_gone() async {
        let toast = CaptureToastState<CaptureReceipt>()
        toast.sheetOpened()
        toast.hold(saved)
        #expect(toast.receipt == nil)

        // However long the dismiss takes, none of the toast's time runs under the sheet.
        await toast.expire { _ in Issue.record("the toast's time ran under the sheet") }
        #expect(toast.receipt == nil)

        toast.sheetGone()
        #expect(toast.receipt == saved)
    }

    @Test func a_save_that_ends_after_its_sheet_is_gone_shows_at_once() {
        // Quick Capture swiped down while its save ran: onDismiss came first.
        let toast = CaptureToastState<CaptureReceipt>()
        toast.sheetOpened()
        toast.sheetGone()
        toast.hold(saved)
        #expect(toast.receipt == saved)

        // A later sheet that saves nothing does not bring it back.
        toast.clear()
        toast.sheetOpened()
        toast.sheetGone()
        #expect(toast.receipt == nil)
    }

    @Test func a_shown_toast_clears_after_its_lifetime() async {
        let toast = shown(saved)
        var slept: [Duration] = []
        await toast.expire { slept.append($0) }

        #expect(slept == [.seconds(4)])
        #expect(toast.receipt == nil)
    }

    @Test func a_sheet_closed_without_a_save_shows_nothing() {
        let toast = CaptureToastState<CaptureReceipt>()
        toast.sheetOpened()
        toast.sheetGone()
        #expect(toast.receipt == nil)
    }

    @Test func a_newer_receipt_outlives_the_cancelled_wait() async {
        let toast = shown(saved)
        await toast.expire { _ in throw CancellationError() }
        #expect(toast.receipt == saved)
    }

    @Test func the_lifetime_clears_only_the_showing_it_timed() async {
        let toast = shown(saved)
        await toast.expire { _ in
            toast.sheetOpened()
            toast.hold(later)
            toast.sheetGone()
        }
        #expect(toast.receipt == later)
    }

    @Test func an_equal_receipt_shown_again_gets_its_own_lifetime() async {
        // Two journal captures to the same day within 4 s leave equal receipts.
        let toast = shown(saved)
        let first = toast.showing
        await toast.expire { _ in
            toast.sheetOpened()
            toast.hold(saved)
            toast.sheetGone()
        }
        #expect(toast.showing == first + 1)
        #expect(toast.receipt == saved)
    }
}
