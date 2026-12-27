import Foundation
import MemryCore
import Testing

@testable import Memry

@Suite("Inbox article extraction")
struct InboxArticleTests {
    private let now = Date(timeIntervalSince1970: 1_790_251_200)
    private let sampleParagraph =
        "<p>Small teams ship in short cycles and write down what they learn as they go.</p>"

    @Test func extracts_metadata_markdown_and_relative_urls() async throws {
        let html = """
        <!DOCTYPE html><html><head>
        <title>How we build</title>
        <meta name="author" content="Kaan">
        <meta name="description" content="Short cycles and clear writing.">
        <meta property="article:published_time" content="2026-05-01">
        <meta property="og:image" content="https://linear.app/hero.png">
        </head><body>
        <nav><a href="/">Home</a></nav>
        <article><h1>How we build</h1><h2>Cycles</h2>
        \(String(repeating: sampleParagraph, count: 12))
        <p><a href="/docs/guide">Read guide</a> and <img src="/chart.png" alt="Chart"></p>
        </article></body></html>
        """
        let url = try #require(URL(string: "https://linear.app/method"))
        let article = try #require(await InboxArticle.extract(html: html, url: url, now: now))

        #expect(article.contentMarkdown.contains("## Cycles"))
        #expect(article.contentMarkdown.contains("https://linear.app/chart.png"))
        #expect(article.contentMarkdown.contains("https://linear.app/docs/guide"))
        #expect(!article.contentMarkdown.contains("[Home]"))
        #expect(article.extractionStatus == .full)
        #expect(article.url == url.absoluteString)
        #expect(article.excerpt == "Short cycles and clear writing.")
        #expect(article.properties.title == "How we build")
        #expect(article.properties.source == url.absoluteString)
        #expect(article.properties.author == "Kaan")
        #expect(article.properties.published == "2026-05-01")
        #expect(article.properties.created == now.ISO8601Format())
        #expect(article.properties.description == "Short cycles and clear writing.")
        #expect(article.heroImage == "https://linear.app/hero.png")
    }

    @Test func empty_non_html_and_malformed_inputs() async throws {
        let url = try #require(URL(string: "https://linear.app/method"))
        #expect(await InboxArticle.extract(html: "", url: url, now: now) == nil)
        #expect(await InboxArticle.extract(html: "   \n\t ", url: url, now: now) == nil)
        #expect(await InboxArticle.extract(html: "<html><body></body></html>", url: url, now: now) == nil)
        #expect(await InboxArticle.extract(html: "plain text without tags", url: url, now: now) == nil)

        let malformedHtml = "<article><h1>Broken</h1><p>Unclosed <b>bold and <i>italic"
            + String(repeating: sampleParagraph, count: 8)
        let malformed = try #require(await InboxArticle.extract(html: malformedHtml, url: url, now: now))
        #expect(malformed.contentMarkdown.contains("Unclosed"))
        #expect(malformed.extractionStatus == .full)
    }

    @Test func unicode_cjk_rtl_and_turkish_diacritics() async throws {
        let url = try #require(URL(string: "https://linear.app/method"))
        let body = "<p>Türkçe: ğüşiöç ĞÜŞİÖÇ. 日本語のテキストと漢字. "
            + "النص العربي من اليمين إلى اليسار 🚀✨.</p>"
        let html = """
        <!DOCTYPE html><html lang="tr"><head><meta charset="utf-8">
        <title>İstanbul &amp; 東京 العربية</title>
        <meta name="author" content="Şükrü Özdemir">
        </head><body><article><h1>İstanbul &amp; 東京 العربية</h1>
        \(String(repeating: body, count: 10))
        <p><img src="/assets/chart.png" alt="Şekil"></p></article></body></html>
        """
        let unicode = try #require(await InboxArticle.extract(html: html, url: url, now: now))
        #expect(unicode.properties.title == "İstanbul & 東京 العربية")
        #expect(unicode.properties.author == "Şükrü Özdemir")
        #expect(unicode.contentMarkdown.contains("ğüşiöç ĞÜŞİÖÇ"))
        #expect(unicode.contentMarkdown.contains("日本語のテキスト"))
        #expect(unicode.contentMarkdown.contains("النص العربي"))
        #expect(unicode.contentMarkdown.contains("🚀✨"))
        #expect(unicode.contentMarkdown.contains("https://linear.app/assets/chart.png"))
    }

    @Test func adversarial_nesting_size_cap_cards_and_tables() async throws {
        let url = try #require(URL(string: "https://linear.app/method"))

        let deepHtml = "<html><head><title>Deep</title></head><body>"
            + String(repeating: "<div>", count: 20_000) + "x</body></html>"
        #expect(await InboxArticle.extract(html: deepHtml, url: url, now: now) == nil)

        let atCapHtml = String(repeating: "<div>", count: 512) + "deep"
        let atCap = await InboxArticle.extract(html: atCapHtml, url: url, now: now)
        #expect(atCap?.extractionStatus != .full)

        let oversizedHtml = String(repeating: "a", count: 10 * 1024 * 1024 + 1)
        #expect(await InboxArticle.extract(html: oversizedHtml, url: url, now: now) == nil)

        let cards = (0..<1_000)
            .map { "<div class=\"card\"><h3>Item \($0)</h3><p>By Author \($0) · 3 min</p></div>" }
            .joined()
        let cardsHtml = "<!DOCTYPE html><html><head><title>Feed</title></head><body>"
            + "<div class=\"feed\">\(cards)</div><article><h1>Featured</h1>"
            + String(repeating: sampleParagraph, count: 10) + "</article></body></html>"
        let cardArticle = try #require(await InboxArticle.extract(html: cardsHtml, url: url, now: now))
        #expect(cardArticle.extractionStatus == .full)
        #expect(cardArticle.contentMarkdown.contains("Small teams ship"))

        let rows = (0..<500)
            .map { "<tr><td>R\($0)C1</td><td>R\($0)C2</td><td>R\($0)C3</td><td>R\($0)C4</td><td>R\($0)C5</td></tr>" }
            .joined()
        let tableHtml = "<!DOCTYPE html><html><head><title>Table</title></head><body>"
            + "<table cellpadding=\"0\" cellspacing=\"0\" border=\"0\"><tbody>\(rows)</tbody></table>"
            + "</body></html>"
        let tableArticle = try #require(await InboxArticle.extract(html: tableHtml, url: url, now: now))
        #expect(tableArticle.extractionStatus == .full)
        #expect(tableArticle.contentMarkdown.contains("R0C1"))
    }
}

@MainActor
@Suite("Inbox article enrichment", .serialized)
struct InboxArticleEnrichTests {
    @Test func extracted_article_enriches_link_capture_with_desktop_metadata_keys() async throws {
        let vault = try InboxTestVault()
        let url = try #require(URL(string: "https://linear.app/method"))
        let outcome = try vault.inbox.captureLink(
            url: url.absoluteString, captureSource: "inline", force: false
        )
        let paragraph =
            "<p>Small teams ship in short cycles and write down what they learn as they go.</p>"
        let html = """
        <html><head><title>How we build</title>
        <meta name="author" content="Kaan">
        <meta name="description" content="Short cycles and clear writing.">
        </head><body><article><h1>How we build</h1><h2>Cycles</h2>
        \(String(repeating: paragraph, count: 12))
        </article></body></html>
        """
        let now = Date(timeIntervalSince1970: 1_790_251_200)
        let article = try #require(await InboxArticle.extract(html: html, url: url, now: now))
        let enriched = try vault.inbox.enrichArticle(
            itemId: outcome.item.id, article: article, heroPath: nil
        )
        #expect(enriched.content?.contains("## Cycles") == true)
        let metadataJson = try #require(enriched.metadataJson)
        let metadata = try #require(
            try JSONSerialization.jsonObject(with: Data(metadataJson.utf8)) as? [String: Any]
        )
        #expect(metadata["url"] as? String == url.absoluteString)
        #expect(metadata["excerpt"] as? String == "Short cycles and clear writing.")
        #expect(metadata["extractionStatus"] as? String == "full")
        let props = try #require(metadata["properties"] as? [String: Any])
        #expect(props["title"] as? String == "How we build")
        #expect(props["source"] as? String == url.absoluteString)
        #expect(props["author"] as? String == "Kaan")
        #expect(props["created"] as? String == now.ISO8601Format())
    }
}
