import Testing

@testable import Memry

// #6667. A Lens save's toast showed at Save, under the closing sheet, and
// its 4 s ran out there when the dismiss was slow. The shell's toast owner
// shows a held receipt only once the sheet is gone. Time is a recorded sleep,
// never the wall clock.

@MainActor
@Suite("Capture toast")
struct CaptureToastStateTests {
    private let saved = CaptureReceipt(kind: .note, id: "note-1", message: "Saved as new note")

    @Test func a_save_under_a_sheet_shows_only_once_the_sheet_is_gone() async {
        let toast = CaptureToastState()
        toast.hold(saved)
        #expect(toast.receipt == nil)

        // However long the dismiss takes, nothing of the toast's time runs under the sheet.
        await toast.expire { _ in Issue.record("the toast's time ran under the sheet") }
        #expect(toast.receipt == nil)

        toast.sheetGone()
        #expect(toast.receipt == saved)
    }

    @Test func a_held_save_lives_as_long_as_a_quick_capture() async {
        let lens = CaptureToastState()
        lens.hold(saved)
        lens.sheetGone()
        let capture = CaptureToastState()
        capture.show(saved)

        var lifetimes: [Duration] = []
        await lens.expire { lifetimes.append($0) }
        await capture.expire { lifetimes.append($0) }

        #expect(lifetimes == [CaptureToastState.lifetime, CaptureToastState.lifetime])
        #expect(lens.receipt == nil)
        #expect(capture.receipt == nil)
    }

    @Test func a_sheet_closed_without_a_save_shows_nothing() {
        let toast = CaptureToastState()
        toast.sheetGone()
        #expect(toast.receipt == nil)
    }

    @Test func a_newer_receipt_outlives_the_cancelled_wait() async {
        let toast = CaptureToastState()
        toast.show(saved)
        await toast.expire { _ in throw CancellationError() }
        #expect(toast.receipt == saved)
    }
}
