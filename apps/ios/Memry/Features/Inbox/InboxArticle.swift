import Foundation
import MemryCore

// D3, article half. Desktop's article job (`processArticleExtractJob`) turns a
// captured page into readable markdown with `memry-web` (Defuddle on html5ever)
// and stores it as the capture's content, which filing then writes as the note
// body. The same Rust extractor runs here through `MemryCore.extractArticleHtml`
// (`useAsync: false`), so a phone capture carries the article a desktop capture
// would without JavaScriptCore.

extension InboxArticle {
    /// The article in `html`, or nil when there is none (`extractionStatus`
    /// `failed`), the input exceeds the HTML cap, or no readable markdown is
    /// produced. Runs off the main thread.
    static func extract(html: String, url: URL, now: Date = .now) async -> InboxArticle? {
        let pageUrl = url.absoluteString
        let timestamp = now.ISO8601Format()
        return await Task.detached(priority: .utility) {
            extractArticleHtml(html: html, url: pageUrl, now: timestamp)
        }.value
    }
}
