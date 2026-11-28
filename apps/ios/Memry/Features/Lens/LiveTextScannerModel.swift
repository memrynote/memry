import CoreGraphics
import Observation
import UIKit
import VisionKit

/// Camera and hardware readiness for `LiveTextScannerSheet`.
/// `.restricted` (MDM / Screen Time, no Settings link) stays strictly separate
/// from `.denied` (user denied, Settings link), matching `Camera.swift`.
enum LiveTextAvailabilityState: Equatable, Sendable {
    case checking, ready, unsupported, denied, restricted
}

/// Visual position and transcript of a recognized text line from VisionKit.
struct LiveTextPositionedLine: Equatable, Sendable {
    let yPos: CGFloat
    let xPos: CGFloat
    let text: String
}

/// Hardware and permission probe for `DataScannerViewController`.
/// Injected in tests because simulators lack camera hardware and `.restricted`.
@MainActor
protocol LiveTextScanningAvailability {
    var isDeviceSupported: Bool { get }
    var isScannerAvailable: Bool { get }
    func authorizationStatus() -> CaptureAuthorizationStatus
    func requestCameraAccess() async -> Bool
}

@MainActor
struct SystemLiveTextScanningAvailability: LiveTextScanningAvailability {
    private let authorization: any CaptureAuthorizing

    init(authorization: any CaptureAuthorizing = SystemCaptureAuthorization()) {
        self.authorization = authorization
    }

    var isDeviceSupported: Bool { DataScannerViewController.isSupported }
    var isScannerAvailable: Bool { DataScannerViewController.isAvailable }
    func authorizationStatus() -> CaptureAuthorizationStatus { authorization.status() }
    func requestCameraAccess() async -> Bool { await authorization.requestAccess() }
}

/// State machine backing `LiveTextScannerSheet`: availability checks, live
/// frame text updates, continuous capture/append buffering, clear, and insert.
@MainActor
@Observable
final class LiveTextScannerModel {
    private let availability: any LiveTextScanningAvailability
    private(set) var availabilityState: LiveTextAvailabilityState
    private(set) var liveText = ""
    var bufferedText = ""
    private(set) var captureCount = 0
    private(set) var scannerFailed = false

    init(availability: any LiveTextScanningAvailability = SystemLiveTextScanningAvailability()) {
        self.availability = availability
        availabilityState = Self.resolveState(from: availability)
    }

    var canCaptureLiveText: Bool { !liveText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    var hasBufferedText: Bool { !bufferedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// Keeps the editable preview tray mounted once the user has captured text,
    /// even if they clear the editor while revising, until explicit `clearBuffer()`.
    var isEditingBuffer: Bool { captureCount > 0 || hasBufferedText }
    var hasInsertableText: Bool { hasBufferedText || canCaptureLiveText }

    /// Re-evaluates camera support and authorization. When `requestIfNotDetermined`
    /// is true and status is `.notDetermined`, asks for access and re-reads
    /// `authorizationStatus` (never mapping the `Bool`, so `.restricted` stays
    /// distinct from `.denied`).
    func refreshAvailability(requestIfNotDetermined: Bool = false) async {
        guard availability.isDeviceSupported else {
            scannerFailed = false
            availabilityState = .unsupported
            return
        }
        if requestIfNotDetermined, availability.authorizationStatus() == .notDetermined {
            _ = await availability.requestCameraAccess()
        }
        scannerFailed = false
        availabilityState = Self.resolveState(from: availability)
    }

    /// Re-checks camera authorization whenever the app returns to the foreground
    /// (for example after granting Camera access in iOS Settings).
    func watchAppDidBecomeActive(_ center: NotificationCenter = .default) async {
        for await _ in center.notifications(named: UIApplication.didBecomeActiveNotification) {
            await refreshAvailability(requestIfNotDetermined: false)
        }
    }

    func updateLiveRecognizedLines(_ lines: [String]) {
        liveText = lines.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }.joined(separator: "\n")
    }

    @discardableResult
    func captureCurrentLiveText() -> Bool { appendText(liveText) }

    @discardableResult
    func appendText(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let existing = bufferedText.trimmingCharacters(in: .whitespacesAndNewlines)
        let formatted = LensTextFormatter.format(existing.isEmpty ? trimmed : "\(existing)\n\n\(trimmed)")
        guard !formatted.isEmpty else { return false }
        bufferedText = formatted.plainText
        captureCount += 1
        Log.capture.info("live text captured", .count(captureCount))
        return true
    }

    func clearBuffer() {
        bufferedText = ""
        captureCount = 0
    }

    /// Formats the editable buffer when non-empty, or falls back to the current
    /// live frame for single-tap insertion.
    func buildScannedText() -> LensScannedText? {
        let result = LensTextFormatter.format(hasBufferedText ? bufferedText : liveText)
        guard !result.isEmpty else { return nil }
        Log.capture.info("live text scan completed", .count(result.paragraphs.count))
        return result
    }

    func reportScannerFailure() {
        scannerFailed = true
        liveText = ""
        Log.capture.error("live text scanner unavailable")
    }

    /// Orders recognized lines top-to-bottom, left-to-right using strict weak
    /// ordering: sort by `(yPos, xPos)`, group consecutive lines within
    /// `rowTolerance` of each row's anchor `yPos`, then sort each row by `(xPos, yPos)`.
    static func orderRecognizedLines(
        _ lines: [LiveTextPositionedLine],
        rowTolerance: CGFloat = 10
    ) -> [String] {
        let finite = lines.filter { $0.xPos.isFinite && $0.yPos.isFinite }
        guard !finite.isEmpty else { return [] }
        let byYThenX = finite.sorted { lhs, rhs in
            if lhs.yPos != rhs.yPos { return lhs.yPos < rhs.yPos }
            return lhs.xPos < rhs.xPos
        }
        var ordered: [String] = []
        ordered.reserveCapacity(byYThenX.count)
        var rowStart = 0
        while rowStart < byYThenX.count {
            let anchorY = byYThenX[rowStart].yPos
            var rowEnd = rowStart + 1
            while rowEnd < byYThenX.count, byYThenX[rowEnd].yPos - anchorY <= rowTolerance {
                rowEnd += 1
            }
            let row = byYThenX[rowStart..<rowEnd].sorted { lhs, rhs in
                if lhs.xPos != rhs.xPos { return lhs.xPos < rhs.xPos }
                return lhs.yPos < rhs.yPos
            }
            ordered.append(contentsOf: row.map(\.text))
            rowStart = rowEnd
        }
        return ordered
    }

    private static func resolveState(from availability: any LiveTextScanningAvailability) -> LiveTextAvailabilityState {
        guard availability.isDeviceSupported else { return .unsupported }
        switch availability.authorizationStatus() {
        case .restricted: return .restricted
        case .denied, .unrecognized: return .denied
        case .authorized: return availability.isScannerAvailable ? .ready : .unsupported
        case .notDetermined: return .checking
        }
    }
}
