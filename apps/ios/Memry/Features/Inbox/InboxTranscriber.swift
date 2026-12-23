import Foundation
import os
import Speech

enum InboxTranscriptionFailure: Equatable, Sendable {
    case permissionDenied
    case onDeviceUnavailable
    case unsupportedLanguage
    case recognitionFailed
}

enum InboxTranscriptionOutcome: Equatable, Sendable {
    case transcribed(String)
    case failed(InboxTranscriptionFailure)
}

/// Transcription as the inbox store calls it. Tests pass `.scripted` so the
/// real speech permission prompt never blocks a test host (#2834).
struct InboxTranscription: Sendable {
    var transcribe: @Sendable (URL) async -> InboxTranscriptionOutcome

    static let onDevice = InboxTranscription(
        transcribe: { await InboxTranscriber.transcribe($0) }
    )
}

protocol InboxRecognitionTask: AnyObject {
    func cancel()
}

extension SFSpeechRecognitionTask: InboxRecognitionTask {}

enum InboxRecognitionResult: Equatable, Sendable {
    case text(String)
    case empty
    case error(Int)
    case timedOut
    case cancelled
}

enum SpeechResolution<Recognizer> {
    case primary(Recognizer, locale: Locale)
    case fallback(Recognizer, locale: Locale, checkedCount: Int)
    case onDeviceUnavailable(checkedCount: Int)
    case unsupportedLanguage
}

extension SpeechResolution: Equatable where Recognizer: Equatable {}
extension SpeechResolution: Sendable where Recognizer: Sendable {}

enum InboxTranscriber {
    static let timeout: Duration = .seconds(600)

    static func transcribe(
        _ url: URL,
        currentLocale: Locale = .current,
        preferredLanguages: [String] = Locale.preferredLanguages,
        log: Log = .capture
    ) async -> InboxTranscriptionOutcome {
        let langCode = languageLogCode(for: currentLocale)
        let status = SFSpeechRecognizer.authorizationStatus()
        if status == .denied || status == .restricted {
            log.notice(
                "voice transcription blocked by speech permission",
                .code("inbox.voice.permissionDenied"),
                langCode,
                .status(status.rawValue)
            )
            return .failed(.permissionDenied)
        }

        let resolution: SpeechResolution<SFSpeechRecognizer> = resolveRecognizer(
            current: currentLocale,
            preferredLanguages: preferredLanguages,
            supportedLocales: SFSpeechRecognizer.supportedLocales()
        ) { locale in
            guard let recognizer = SFSpeechRecognizer(locale: locale) else { return nil }
            return (recognizer: recognizer, locale: recognizer.locale, supportsOnDevice: recognizer.supportsOnDeviceRecognition)
        }

        let recognizer: SFSpeechRecognizer
        switch resolution {
        case let .primary(found, _):
            recognizer = found
        case let .fallback(found, _, checkedCount):
            log.notice(
                "voice transcription used same-language fallback",
                .code("inbox.voice.fallbackUsed"),
                langCode,
                .count(checkedCount)
            )
            recognizer = found
        case let .onDeviceUnavailable(checkedCount):
            log.notice(
                "voice transcription unavailable on device for locale",
                .code("inbox.voice.onDeviceUnavailable"),
                langCode,
                .count(checkedCount)
            )
            return .failed(.onDeviceUnavailable)
        case .unsupportedLanguage:
            log.notice(
                "voice transcription unsupported for locale",
                .code("inbox.voice.unsupportedLanguage"),
                langCode
            )
            return .failed(.unsupportedLanguage)
        }

        let authorizedStatus = await authorize()
        guard authorizedStatus == .authorized else {
            log.notice(
                "voice transcription blocked by speech permission",
                .code("inbox.voice.permissionDenied"),
                langCode,
                .status(authorizedStatus.rawValue)
            )
            return .failed(.permissionDenied)
        }

        let request = SFSpeechURLRecognitionRequest(url: url)
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        let result = await recognize(timeout: timeout) { finish in
            recognizer.recognitionTask(with: request) { result, error in
                if let result, result.isFinal {
                    let text = result.bestTranscription.formattedString
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                    finish(text.isEmpty ? .empty : .text(text))
                } else if let error {
                    finish(.error((error as NSError).code))
                }
            }
        }
        return outcome(for: result, locale: currentLocale, log: log)
    }

    static func outcome(
        for result: InboxRecognitionResult,
        locale: Locale = .current,
        log: Log = .capture
    ) -> InboxTranscriptionOutcome {
        let langCode = languageLogCode(for: locale)
        switch result {
        case let .text(text):
            return .transcribed(text)
        case .empty:
            log.notice("voice transcription returned empty text", .code("inbox.voice.emptyResult"), langCode)
            return .failed(.recognitionFailed)
        case let .error(code):
            log.notice(
                "voice transcription recognition failed",
                .code("inbox.voice.recognitionError"),
                langCode,
                .status(code)
            )
            return .failed(.recognitionFailed)
        case .timedOut:
            log.notice("voice transcription timed out", .code("inbox.voice.timedOut"), langCode)
            return .failed(.recognitionFailed)
        case .cancelled:
            log.notice("voice transcription cancelled", .code("inbox.voice.cancelled"), langCode)
            return .failed(.recognitionFailed)
        }
    }

    static func resolveRecognizer<Recognizer>(
        current: Locale = .current,
        preferredLanguages: [String] = Locale.preferredLanguages,
        supportedLocales: Set<Locale>,
        make: (Locale) -> (recognizer: Recognizer, locale: Locale, supportsOnDevice: Bool)?
    ) -> SpeechResolution<Recognizer> {
        var seenResolved: Set<String> = []
        var sawAnyRecognizer = false
        var checkedCount = 0

        if let primary = make(current) {
            sawAnyRecognizer = true
            checkedCount += 1
            seenResolved.insert(canonicalLocaleID(primary.locale))
            if primary.supportsOnDevice {
                return .primary(primary.recognizer, locale: primary.locale)
            }
        }

        guard let targetLanguage = current.language.languageCode?.identifier else {
            return sawAnyRecognizer ? .onDeviceUnavailable(checkedCount: checkedCount) : .unsupportedLanguage
        }
        let targetScript = current.language.script?.identifier
        let targetRegion = current.region?.identifier

        var fallbackCandidates: [Locale] = []
        var seenCandidates: Set<String> = [canonicalLocaleID(current)]
        seenCandidates.formUnion(seenResolved)

        for id in preferredLanguages {
            let candidate = Locale(identifier: id)
            guard candidate.language.languageCode?.identifier == targetLanguage else { continue }
            let key = canonicalLocaleID(candidate)
            if seenCandidates.insert(key).inserted {
                fallbackCandidates.append(candidate)
            }
        }

        let sameLanguageSupported = supportedLocales
            .filter { $0.language.languageCode?.identifier == targetLanguage }
            .sorted { lhs, rhs in
                let lhsScript = lhs.language.script?.identifier == targetScript
                let rhsScript = rhs.language.script?.identifier == targetScript
                if lhsScript != rhsScript { return lhsScript }
                let lhsRegion = lhs.region?.identifier == targetRegion
                let rhsRegion = rhs.region?.identifier == targetRegion
                if lhsRegion != rhsRegion { return lhsRegion }
                return lhs.identifier < rhs.identifier
            }

        for candidate in sameLanguageSupported {
            let key = canonicalLocaleID(candidate)
            if seenCandidates.insert(key).inserted {
                fallbackCandidates.append(candidate)
            }
        }

        for candidate in fallbackCandidates {
            guard let found = make(candidate) else { continue }
            let resolvedKey = canonicalLocaleID(found.locale)
            guard seenResolved.insert(resolvedKey).inserted else { continue }
            sawAnyRecognizer = true
            checkedCount += 1
            if found.supportsOnDevice {
                return .fallback(found.recognizer, locale: found.locale, checkedCount: checkedCount)
            }
        }

        return sawAnyRecognizer ? .onDeviceUnavailable(checkedCount: checkedCount) : .unsupportedLanguage
    }

    private static func canonicalLocaleID(_ locale: Locale) -> String {
        locale.identifier.replacingOccurrences(of: "_", with: "-").lowercased()
    }

    static func languageLogCode(for locale: Locale) -> LogDetail {
        let code: ErrorCode = switch locale.language.languageCode?.identifier {
        case "ar": "lang.ar"
        case "cs": "lang.cs"
        case "da": "lang.da"
        case "de": "lang.de"
        case "el": "lang.el"
        case "en": "lang.en"
        case "es": "lang.es"
        case "fi": "lang.fi"
        case "fil": "lang.fil"
        case "fr": "lang.fr"
        case "he": "lang.he"
        case "hr": "lang.hr"
        case "hu": "lang.hu"
        case "id": "lang.id"
        case "it": "lang.it"
        case "ja": "lang.ja"
        case "ko": "lang.ko"
        case "ms": "lang.ms"
        case "nb", "nn", "no": "lang.no"
        case "nl": "lang.nl"
        case "pl": "lang.pl"
        case "pt": "lang.pt"
        case "ro": "lang.ro"
        case "ru": "lang.ru"
        case "sk": "lang.sk"
        case "sv": "lang.sv"
        case "th": "lang.th"
        case "tr": "lang.tr"
        case "uk": "lang.uk"
        case "vi": "lang.vi"
        case "zh": "lang.zh"
        default: "lang.other"
        }
        return .code(code)
    }

    /// Runs one recognition and returns its result exactly once: on the first
    /// `finish`, on `timeout`, or when the caller is cancelled. `start` returns
    /// the task, which is held until then so iOS cannot drop it mid-recognition,
    /// and cancelled once the result is in (#2864).
    static func recognize(
        timeout: Duration,
        start: (@escaping @Sendable (InboxRecognitionResult) -> Void) -> any InboxRecognitionTask
    ) async -> InboxRecognitionResult {
        let pending = PendingRecognition()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                pending.begin(continuation)
                let task = start { pending.finish($0) }
                pending.hold(task)
                Task {
                    try? await Task.sleep(for: timeout)
                    pending.finish(.timedOut)
                }
            }
        } onCancel: {
            pending.finish(.cancelled)
        }
    }

    private final class PendingRecognition: Sendable {
        private struct State {
            var continuation: CheckedContinuation<InboxRecognitionResult, Never>?
            var task: (any InboxRecognitionTask)?
            var result: InboxRecognitionResult?
        }

        private let state = OSAllocatedUnfairLock(uncheckedState: State())

        func begin(_ continuation: CheckedContinuation<InboxRecognitionResult, Never>) {
            let early = state.withLockUnchecked { state -> InboxRecognitionResult? in
                if state.result == nil { state.continuation = continuation }
                return state.result
            }
            if let early { continuation.resume(returning: early) }
        }

        func hold(_ task: any InboxRecognitionTask) {
            let done = state.withLockUnchecked { state -> Bool in
                if state.result == nil { state.task = task }
                return state.result != nil
            }
            if done { task.cancel() }
        }

        func finish(_ result: InboxRecognitionResult) {
            let taken = state.withLockUnchecked { state -> (CheckedContinuation<InboxRecognitionResult, Never>?, (any InboxRecognitionTask)?)? in
                guard state.result == nil else { return nil }
                state.result = result
                defer { state.continuation = nil; state.task = nil }
                return (state.continuation, state.task)
            }
            guard let taken else { return }
            taken.1?.cancel()
            taken.0?.resume(returning: result)
        }
    }

    private static func authorize() async -> SFSpeechRecognizerAuthorizationStatus {
        let current = SFSpeechRecognizer.authorizationStatus()
        guard current == .notDetermined else { return current }
        return await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
    }
}
