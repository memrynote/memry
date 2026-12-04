import Foundation

// Lens step 08 (#5981). `lens_scan_completed` and `lens_ocr_completed`. Every
// value below comes from a closed switch over a Lens enum: no title, filename,
// note id or recognized text has a field to go in. The contract allows one
// dimension per event, so the scan event carries the output mode as `format`,
// the destination kind as `objectType` and the page count as a metric; the
// OCR event carries the page-count bucket as `result_bucket`.

/// What a closed `LensFlowSheet` reports, all of it enumerable or a count.
struct LensScanFacts {
    let source: LensCaptureSource
    let mode: LensOutputMode
    let destination: LensDestination.Kind
    let pageCount: Int
    let outcome: TelemetryResult
    let duration: TimeInterval
}

enum LensTelemetry {
    static func scanCompleted(_ facts: LensScanFacts, surface: TelemetrySurface) -> TelemetryEvent {
        var event = TelemetryEvent.make(
            .lensScanCompleted, surface: surface, action: "completed", result: facts.outcome
        )
        event.source = value(facts.source)
        event.objectType = value(facts.destination)
        event.dimensions = TelemetryEvent.dimension(.format, value(facts.mode))
        event.metrics = TelemetryMetrics(
            durationMs: max(0, facts.duration * 1000), itemCount: Double(max(0, facts.pageCount))
        )
        return event
    }

    /// `pageCount` is `nil` for live text, which has no pages.
    static func ocrCompleted(
        source: StaticString,
        pageCount: Int?,
        outcome: TelemetryResult,
        surface: TelemetrySurface
    ) -> TelemetryEvent {
        var event = TelemetryEvent.make(.lensOcrCompleted, surface: surface, action: "completed", result: outcome)
        event.source = source.description
        event.dimensions = pageCount.flatMap { TelemetryEvent.dimension(.resultBucket, pageCountBucket($0)) }
        return event
    }

    static func record(_ event: TelemetryEvent) {
        Task { await Telemetry.shared.record(event) }
    }

    static func pageCountBucket(_ count: Int) -> String {
        switch count {
        case ...0: "0"
        case 1: "1"
        case 2 ... 5: "2_5"
        default: "6_plus"
        }
    }

    static func value(_ source: LensCaptureSource) -> String {
        switch source {
        case .documentScan: "document_scan"
        case .cameraPhoto: "camera"
        case .photoLibrary: "photo_library"
        case .chooseSource: "choose_source"
        }
    }

    static func value(_ mode: LensOutputMode) -> String {
        switch mode {
        case .searchablePDF: "searchable_pdf"
        case .images: "images"
        case .ocrText: "ocr_text"
        case .documentAndText: "document_and_text"
        }
    }

    static func value(_ destination: LensDestination.Kind) -> String {
        switch destination {
        case .currentNote: "current_note"
        case .existingNote: "existing_note"
        case .newNote: "new_note"
        case .journal: "journal"
        case .inbox: "inbox"
        }
    }

    /// A finished scan's OCR outcome: `skipped` when recognition never ran.
    static func outcome(_ state: LensOCRState) -> TelemetryResult {
        switch state {
        case .ready: .success
        case .failed: .failed
        case .running: .canceled
        case .idle: .skipped
        }
    }
}
