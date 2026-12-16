import Foundation

enum SemanticSearchCopy {
    static let title = String(localized: "Semantic search")
    static let toggle = String(localized: "Search by meaning")
    static let toggleDetail = String(localized: "Finds notes by what they mean, not only by their words.")

    static func footer(size: String) -> String {
        String(
            localized: """
                Downloads a \(size) model once, on Wi-Fi only. A personal hotspot or Low Data Mode counts as \
                cellular, so the download waits for Wi-Fi. The model and the search index stay on this \
                \(ThisDevice.noun) and never sync.
                """
        )
    }

    static let downloading = String(localized: "Downloading model")
    static let waitingForWifi = String(localized: "Waiting for Wi-Fi")
    static func progress(received: String, total: String) -> String { String(localized: "\(received) of \(total)") }
    static func paused(received: String, total: String) -> String {
        String(localized: "Paused at \(received) of \(total). Continues on Wi-Fi.")
    }

    static let ready = String(localized: "Model ready")
    static let indexed = String(localized: "Notes indexed")
    static func indexedCount(_ embedded: UInt32, of total: UInt32) -> String {
        String(localized: "\(embedded) of \(total)")
    }

    static let damagedTitle = String(localized: "The download was damaged.")
    static let damagedGuidance = String(localized: "Memry deleted the damaged part. Try again to download it fresh.")
    static let serverTitle = String(localized: "The download server did not answer as expected.")
    static let serverGuidance = String(localized: "Nothing was saved from that answer. Try again later.")
    static let networkTitle = String(localized: "The download stopped.")
    static let networkGuidance = String(
        localized: "Check your connection, then try again. It continues where it stopped."
    )
    static let storageTitle = String(localized: "The model could not be saved.")
    static let storageGuidance = String(localized: "Free up space, then try again.")
    static let retry = String(localized: "Try again")

    static let turnOffTitle = String(localized: "Turn off semantic search?")
    static func turnOffMessage(size: String) -> String {
        String(
            localized: """
                This deletes the \(size) model and the search index from this \(ThisDevice.noun). Your notes \
                are not changed. Turning it on again downloads the model again.
                """
        )
    }
    static let turnOffConfirm = String(localized: "Turn off and delete")
}
