import Foundation
import SwiftUI
import Testing

@testable import Memry

@Suite("HugeIconCatalog chunked archive, parity, and concurrency", .serialized)
struct HugeIconCatalogTests {
    private static func referenceDisplayName(_ iconName: String) -> String {
        let stripped = iconName.hasSuffix("Icon") ? String(iconName.dropLast(4)) : iconName
        var out = ""
        let chars = Array(stripped)
        for (index, current) in chars.enumerated() {
            if index > 0 {
                let prev = chars[index - 1]
                let next: Character? = index + 1 < chars.count ? chars[index + 1] : nil
                let boundary =
                    (prev.isLowercase && current.isUppercase) ||
                    (prev.isUppercase && current.isUppercase && (next?.isLowercase == true)) ||
                    (prev.isLetter && current.isNumber) ||
                    (prev.isNumber && current.isLetter)
                if boundary { out.append(" ") }
            }
            out.append(current)
        }
        return out.isEmpty ? iconName : out
    }

    private static func referenceSearch(_ query: String, names: [String]) -> [String] {
        let words = query.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
        guard !words.isEmpty else { return names }
        return names.filter { name in
            let searchable = referenceDisplayName(name).lowercased()
            return words.allSatisfy { searchable.contains($0) }
        }
    }

    @Test func all_5779_icons_are_sorted_lookupable_and_decode_valid_primitives() throws {
        HugeIconCatalog.clearCache()
        let url = try #require(Bundle.main.url(forResource: "hugeicons", withExtension: "bin"))
        let archive = try HugeIconArchive(contentsOf: url)
        #expect(archive.iconCount == 5779)
        #expect(archive.chunkSize == 64)
        #expect(archive.chunkCount == 91)

        let names = HugeIconCatalog.allNames()
        #expect(names.count == 5779)
        #expect(Set(names).count == 5779)
        for index in 1..<names.count {
            #expect(names[index - 1] < names[index], "names must remain sorted at \(index)")
        }

        var modesSeen: Set<HugeIconCatalog.PaintMode> = []
        var customStrokeWidthsSeen: Set<Double> = []
        var totalPrimitives = 0

        for (index, name) in names.enumerated() {
            #expect(archive.iconIndex(named: name) == index)
            #expect(HugeIconCatalog.hasIcon(named: name))
            let raw = try #require(HugeIconCatalog.rawPrimitives(named: name))
            #expect(!raw.isEmpty)
            totalPrimitives += raw.count
            for primitive in raw {
                #expect(!primitive.path.isEmpty)
                #expect(primitive.strokeWidth > 0 && primitive.strokeWidth.isFinite)
                modesSeen.insert(primitive.mode)
                if primitive.strokeWidth != 1.5 {
                    customStrokeWidthsSeen.insert(Double(primitive.strokeWidth))
                }
            }
        }

        #expect(totalPrimitives == 19570)
        #expect(modesSeen == [.stroke, .fill, .fillAndStroke])
        #expect(!customStrokeWidthsSeen.isEmpty)
    }

    @Test func compiled_primitives_cover_first_middle_last_and_chunk_boundaries() throws {
        HugeIconCatalog.clearCache()
        let names = HugeIconCatalog.allNames()
        let sampleIndices = [0, 1, 63, 64, 65, 127, 128, names.count / 2, names.count - 2, names.count - 1]
        for index in sampleIndices {
            let name = names[index]
            let raw = try #require(HugeIconCatalog.rawPrimitives(named: name))
            let compiled = try #require(HugeIconCatalog.compiledPrimitives(named: name))
            #expect(compiled.count == raw.count)
            for (prim, comp) in zip(raw, compiled) {
                #expect(comp.mode == prim.mode)
                #expect(comp.strokeWidth == prim.strokeWidth)
                #expect(comp.path.boundingRect == SVGPathParser.parse(prim.path).boundingRect)
            }
        }
    }

    @Test func missing_and_edge_names_return_false_and_nil() {
        let missing = [
            "",
            "Icon",
            "A",
            "DoesNotExistIcon",
            "book01icon",
            "Book01",
            "000000Icon",
            "ZzzzzzIcon",
            "StarIcon ",
            " StarIcon",
            "🚀"
        ]
        for name in missing {
            #expect(!HugeIconCatalog.hasIcon(named: name), "unexpected match for \(name)")
            #expect(HugeIconCatalog.rawPrimitives(named: name) == nil)
            #expect(HugeIconCatalog.compiledPrimitives(named: name) == nil)
        }
    }

    @Test func display_name_matches_reference_across_all_5779_icons_and_edge_cases() {
        let names = HugeIconCatalog.allNames()
        for name in names {
            #expect(HugeIconCatalog.displayName(name) == Self.referenceDisplayName(name))
        }
        let edges = [
            "",
            "Icon",
            "AIcon",
            "Book01Icon",
            "XMLParserIcon",
            "HTTP2ClientIcon",
            "3DViewIcon",
            "Abc123DefIcon",
            "Café01Icon",
            "ÜberXML2Icon"
        ]
        for edge in edges {
            #expect(HugeIconCatalog.displayName(edge) == Self.referenceDisplayName(edge))
        }
    }

    @Test func search_matches_reference_across_queries() {
        HugeIconCatalog.clearCache()
        let names = HugeIconCatalog.allNames()
        let queries = [
            "",
            "   \t\n ",
            "book",
            "BOOK",
            "arrow left",
            "01",
            "calendar check",
            "star",
            "folder 02",
            "xyznotaniconname",
            "  note   edit  "
        ]
        for query in queries {
            #expect(HugeIconCatalog.search(query) == Self.referenceSearch(query, names: names))
        }
    }

    @Test func concurrent_lookups_search_and_cache_clear_are_thread_safe() async throws {
        HugeIconCatalog.clearCache()
        let names = HugeIconCatalog.allNames()
        let expectedBook = HugeIconCatalog.search("book")
        let targets = stride(from: 0, to: names.count, by: 289).map { names[$0] }

        await withTaskGroup(of: Bool.self) { group in
            for worker in 0..<16 {
                group.addTask {
                    for round in 0..<25 {
                        let name = targets[(worker + round) % targets.count]
                        guard HugeIconCatalog.hasIcon(named: name),
                              let compiled = HugeIconCatalog.compiledPrimitives(named: name),
                              !compiled.isEmpty
                        else {
                            return false
                        }
                        if (worker + round).isMultiple(of: 11) {
                            guard HugeIconCatalog.search("book") == expectedBook else {
                                return false
                            }
                        }
                        if worker == 0 && round == 12 {
                            HugeIconCatalog.clearCache()
                        }
                    }
                    return true
                }
            }
            for await passed in group {
                #expect(passed)
            }
        }
    }

    @Test func vault_media_caches_clear_all_resets_catalog_cleanly() throws {
        let before = try #require(HugeIconCatalog.rawPrimitives(named: "StarIcon"))
        VaultMediaCaches.clearAll()
        let after = try #require(HugeIconCatalog.rawPrimitives(named: "StarIcon"))
        #expect(before == after)
    }

    @Test func archive_rejects_malformed_headers_and_oversized_chunks() throws {
        #expect(throws: HugeIconArchiveError.fileTooSmall) {
            _ = try HugeIconArchive(data: Data([0x48, 0x49, 0x43]))
        }

        var badMagic = Data(repeating: 0, count: 24)
        badMagic[0] = 0x58
        #expect(throws: HugeIconArchiveError.invalidMagic) {
            _ = try HugeIconArchive(data: badMagic)
        }

        let zeroChunk = Data([0x48, 0x49, 0x43, 0x31]) + Data(repeating: 0, count: 20)
        #expect(throws: HugeIconArchiveError.invalidHeader) {
            _ = try HugeIconArchive(data: zeroChunk)
        }

        func appendUInt32(_ data: inout Data, _ value: UInt32) {
            var encoded = value.littleEndian
            withUnsafeBytes(of: &encoded) { data.append(contentsOf: $0) }
        }

        // Regression: iconCount > 0 with chunkSize == 0 must throw invalidHeader instead of trapping on div-by-zero.
        var divZeroHeader = Data([0x48, 0x49, 0x43, 0x31])
        appendUInt32(&divZeroHeader, 1)
        appendUInt32(&divZeroHeader, 0)
        appendUInt32(&divZeroHeader, 1)
        appendUInt32(&divZeroHeader, 4)
        appendUInt32(&divZeroHeader, 0)
        #expect(throws: HugeIconArchiveError.invalidHeader) {
            _ = try HugeIconArchive(data: divZeroHeader)
        }

        // Valid header with iconCount=1, chunkSize=64, chunkCount=1, nameBytesLength=4, but missing sections.
        var truncated = Data([0x48, 0x49, 0x43, 0x31])
        appendUInt32(&truncated, 1)
        appendUInt32(&truncated, 64)
        appendUInt32(&truncated, 1)
        appendUInt32(&truncated, 4)
        appendUInt32(&truncated, 0)
        #expect(throws: HugeIconArchiveError.truncatedSection) {
            _ = try HugeIconArchive(data: truncated)
        }

        // Regression: oversized uncompressedLength must be rejected before allocating a decompression buffer.
        for badRawLen in [UInt32(HugeIconArchive.maxUncompressedChunkBytes + 1), UInt32.max] {
            var bomb = Data([0x48, 0x49, 0x43, 0x31])
            appendUInt32(&bomb, 1)
            appendUInt32(&bomb, 64)
            appendUInt32(&bomb, 1)
            appendUInt32(&bomb, 4)
            appendUInt32(&bomb, 0)
            appendUInt32(&bomb, 0)
            appendUInt32(&bomb, 4)
            bomb.append(contentsOf: Array("Test".utf8))
            appendUInt32(&bomb, 0)
            appendUInt32(&bomb, 0)
            appendUInt32(&bomb, badRawLen)
            #expect(throws: HugeIconArchiveError.invalidChunkBounds(0)) {
                _ = try HugeIconArchive(data: bomb)
            }
        }
    }

    @Test func archive_rejects_corrupt_payloads_and_records() throws {
        let url = try #require(Bundle.main.url(forResource: "hugeicons", withExtension: "bin"))
        var corrupted = try Data(contentsOf: url)
        let lastByteIndex = corrupted.count - 1
        corrupted[lastByteIndex] ^= 0xFF
        corrupted[lastByteIndex - 1] ^= 0xFF
        corrupted[lastByteIndex - 2] ^= 0xFF
        let corruptArchive = try HugeIconArchive(data: corrupted)
        #expect(throws: HugeIconArchiveError.decompressionFailed(corruptArchive.chunkCount - 1)) {
            _ = try corruptArchive.decompressChunk(corruptArchive.chunkCount - 1)
        }
        // Other untouched chunks still decompress cleanly.
        let chunk0 = try corruptArchive.decompressChunk(0)
        #expect(!chunk0.isEmpty)

        // Out-of-range chunkIndex in decodePrimitives triggers invalidChunkBounds.
        #expect(throws: HugeIconArchiveError.invalidChunkBounds(-1)) {
            _ = try corruptArchive.decodePrimitives(inChunk: chunk0, chunkIndex: -1, localIndex: 0)
        }
        #expect(throws: HugeIconArchiveError.invalidChunkBounds(corruptArchive.chunkCount)) {
            _ = try corruptArchive.decodePrimitives(
                inChunk: chunk0,
                chunkIndex: corruptArchive.chunkCount,
                localIndex: 0
            )
        }

        // Truncated uncompressed chunk record triggers corruptChunkRecord.
        #expect(throws: HugeIconArchiveError.corruptChunkRecord(0)) {
            _ = try corruptArchive.decodePrimitives(inChunk: [0x01], chunkIndex: 0, localIndex: 0)
        }

        // Non-finite or non-positive custom strokeWidth triggers corruptChunkRecord.
        for badWidth in [Double.nan, Double.infinity, 0.0, -1.5] {
            var badRecord: [UInt8] = [0x01, 0x00, 0x80, 0x02, 0x00]
            var bits = badWidth.bitPattern.littleEndian
            withUnsafeBytes(of: &bits) { badRecord.append(contentsOf: $0) }
            badRecord.append(contentsOf: Array("M0".utf8))
            #expect(throws: HugeIconArchiveError.corruptChunkRecord(0)) {
                _ = try corruptArchive.decodePrimitives(inChunk: badRecord, chunkIndex: 0, localIndex: 0)
            }
        }
    }
}
