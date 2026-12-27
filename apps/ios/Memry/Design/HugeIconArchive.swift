import Compression
import CoreGraphics
import Foundation

/// Errors thrown when opening or decoding a chunked `HIC1` HugeIcons binary archive.
enum HugeIconArchiveError: Error, Equatable, Sendable {
    case fileTooSmall
    case invalidMagic
    case invalidHeader
    case truncatedSection
    case invalidNameOffsets
    case invalidChunkBounds(Int)
    case decompressionFailed(Int)
    case corruptChunkRecord(Int)
}

/// Read-only memory-mapped reader for `Resources/hugeicons.bin` (`HIC1` format).
///
/// The archive stores a sorted UTF-8 icon name directory up front for O(log N)
/// zero-decompression lookups and partitions SVG path records into 64-icon
/// raw-deflate chunks so Frame-1 lookups inflate only the single chunk needed.
struct HugeIconArchive: Sendable {
    fileprivate struct Header {
        let iconCount: Int
        let chunkSize: Int
        let chunkCount: Int
        let nameBytesLength: Int
    }

    fileprivate struct ChunkDescriptor {
        let compressedOffset: Int
        let compressedLength: Int
        let uncompressedLength: Int
    }

    private static let magic: [UInt8] = [0x48, 0x49, 0x43, 0x31] // "HIC1"
    private static let headerSize = 24
    private static let chunkEntrySize = 12
    private static let customStrokeWidthFlag: UInt8 = 0x80
    private static let defaultStrokeWidth: CGFloat = 1.5
    static let maxUncompressedChunkBytes = 4 * 1024 * 1024

    let data: Data
    let iconCount: Int
    let chunkSize: Int
    let chunkCount: Int
    private let nameOffsetsStart: Int
    private let nameBytesStart: Int
    private let nameBytesLength: Int
    private let chunkTableStart: Int
    private let payloadsStart: Int

    init(contentsOf url: URL) throws {
        let mapped = try Data(contentsOf: url, options: .mappedIfSafe)
        try self.init(data: mapped)
    }

    init(data: Data) throws {
        guard data.count >= Self.headerSize else {
            throw HugeIconArchiveError.fileTooSmall
        }
        let header = try Self.parseHeader(from: data)
        let offsetsStart = Self.headerSize
        let (offsetsByteCount, offsetsOverflow) = (header.iconCount + 1).multipliedReportingOverflow(by: 4)
        let (namesStart, namesStartOverflow) = offsetsStart.addingReportingOverflow(offsetsByteCount)
        let (tableStart, tableStartOverflow) = namesStart.addingReportingOverflow(header.nameBytesLength)
        let (tableByteCount, tableSizeOverflow) = header.chunkCount.multipliedReportingOverflow(by: Self.chunkEntrySize)
        let (chunksStart, chunksStartOverflow) = tableStart.addingReportingOverflow(tableByteCount)
        guard !offsetsOverflow, !namesStartOverflow, !tableStartOverflow,
              !tableSizeOverflow, !chunksStartOverflow,
              chunksStart <= data.count
        else {
            throw HugeIconArchiveError.truncatedSection
        }

        try Self.validateDirectory(
            in: data,
            header: header,
            offsetsStart: offsetsStart,
            tableStart: tableStart,
            payloadsStart: chunksStart
        )

        self.data = data
        self.iconCount = header.iconCount
        self.chunkSize = header.chunkSize
        self.chunkCount = header.chunkCount
        self.nameOffsetsStart = offsetsStart
        self.nameBytesStart = namesStart
        self.nameBytesLength = header.nameBytesLength
        self.chunkTableStart = tableStart
        self.payloadsStart = chunksStart
    }

    func iconIndex(named name: String) -> Int? {
        guard iconCount > 0 else { return nil }
        var targetName = name
        return targetName.withUTF8 { target in
            data.withUnsafeBytes { raw in
                var low = 0
                var high = iconCount - 1
                while low <= high {
                    let mid = low + (high - low) / 2
                    let order = compareName(at: mid, to: target, in: raw)
                    if order == 0 {
                        return mid
                    } else if order < 0 {
                        low = mid + 1
                    } else {
                        high = mid - 1
                    }
                }
                return nil
            }
        }
    }

    func allNames() -> [String] {
        guard iconCount > 0 else { return [] }
        return data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else {
                return []
            }
            var names: [String] = []
            names.reserveCapacity(iconCount)
            for index in 0..<iconCount {
                let start = Int(
                    raw.loadUnaligned(fromByteOffset: nameOffsetsStart + index * 4, as: UInt32.self).littleEndian
                )
                let end = Int(
                    raw.loadUnaligned(fromByteOffset: nameOffsetsStart + (index + 1) * 4, as: UInt32.self).littleEndian
                )
                guard start <= end, end <= nameBytesLength else { break }
                let slice = UnsafeBufferPointer(start: base.advanced(by: nameBytesStart + start), count: end - start)
                guard let name = String(bytes: slice, encoding: .utf8) else { break }
                names.append(name)
            }
            return names
        }
    }

    func chunkLocation(for iconIndex: Int) -> (chunkIndex: Int, localIndex: Int) {
        (iconIndex / chunkSize, iconIndex % chunkSize)
    }

    func decompressChunk(_ chunkIndex: Int) throws -> [UInt8] {
        guard chunkIndex >= 0, chunkIndex < chunkCount else {
            throw HugeIconArchiveError.invalidChunkBounds(chunkIndex)
        }
        let descriptor = chunkDescriptor(at: chunkIndex)
        let start = payloadsStart + descriptor.compressedOffset
        guard start >= payloadsStart,
              start + descriptor.compressedLength <= data.count,
              descriptor.uncompressedLength >= 0,
              descriptor.uncompressedLength <= Self.maxUncompressedChunkBytes
        else {
            throw HugeIconArchiveError.invalidChunkBounds(chunkIndex)
        }
        if descriptor.uncompressedLength == 0 { return [] }

        let capacity = descriptor.uncompressedLength + 1
        return try [UInt8](unsafeUninitializedCapacity: capacity) { buffer, initializedCount in
            guard let dstBase = buffer.baseAddress else {
                throw HugeIconArchiveError.decompressionFailed(chunkIndex)
            }
            let decodedCount: Int = data.withUnsafeBytes { raw in
                guard let srcBase = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else {
                    return 0
                }
                return compression_decode_buffer(
                    dstBase,
                    capacity,
                    srcBase.advanced(by: start),
                    descriptor.compressedLength,
                    nil,
                    COMPRESSION_ZLIB
                )
            }
            guard decodedCount == descriptor.uncompressedLength else {
                initializedCount = 0
                throw HugeIconArchiveError.decompressionFailed(chunkIndex)
            }
            initializedCount = decodedCount
        }
    }

    func decodePrimitives(
        inChunk bytes: [UInt8],
        chunkIndex: Int,
        localIndex: Int
    ) throws -> [HugeIconCatalog.Primitive] {
        guard chunkIndex >= 0, chunkIndex < chunkCount else {
            throw HugeIconArchiveError.invalidChunkBounds(chunkIndex)
        }
        let countInChunk = min(chunkSize, iconCount - chunkIndex * chunkSize)
        guard localIndex >= 0, localIndex < countInChunk else {
            throw HugeIconArchiveError.corruptChunkRecord(chunkIndex)
        }
        return try bytes.withUnsafeBytes { raw in
            var cursor = 0
            for _ in 0..<localIndex {
                cursor = try skipIconRecord(in: raw, from: cursor, chunkIndex: chunkIndex)
            }
            return try readIconRecord(in: raw, from: cursor, chunkIndex: chunkIndex)
        }
    }

    func primitives(forIconIndex iconIndex: Int) throws -> [HugeIconCatalog.Primitive] {
        let location = chunkLocation(for: iconIndex)
        let bytes = try decompressChunk(location.chunkIndex)
        return try decodePrimitives(inChunk: bytes, chunkIndex: location.chunkIndex, localIndex: location.localIndex)
    }
}

private extension HugeIconArchive {
    static func parseHeader(from data: Data) throws -> Header {
        try data.withUnsafeBytes { raw in
            guard raw[0] == magic[0],
                  raw[1] == magic[1],
                  raw[2] == magic[2],
                  raw[3] == magic[3]
            else {
                throw HugeIconArchiveError.invalidMagic
            }
            let count = Int(raw.loadUnaligned(fromByteOffset: 4, as: UInt32.self).littleEndian)
            let chunkLen = Int(raw.loadUnaligned(fromByteOffset: 8, as: UInt32.self).littleEndian)
            let chunks = Int(raw.loadUnaligned(fromByteOffset: 12, as: UInt32.self).littleEndian)
            let namesLen = Int(raw.loadUnaligned(fromByteOffset: 16, as: UInt32.self).littleEndian)
            let reserved = raw.loadUnaligned(fromByteOffset: 20, as: UInt32.self).littleEndian
            guard chunkLen > 0, reserved == 0 else {
                throw HugeIconArchiveError.invalidHeader
            }
            let expectedChunks = count == 0 ? 0 : (count - 1) / chunkLen + 1
            guard chunks == expectedChunks else {
                throw HugeIconArchiveError.invalidHeader
            }
            return Header(iconCount: count, chunkSize: chunkLen, chunkCount: chunks, nameBytesLength: namesLen)
        }
    }

    static func validateDirectory(
        in data: Data,
        header: Header,
        offsetsStart: Int,
        tableStart: Int,
        payloadsStart: Int
    ) throws {
        try data.withUnsafeBytes { raw in
            let firstOffset = Int(raw.loadUnaligned(fromByteOffset: offsetsStart, as: UInt32.self).littleEndian)
            let lastOffset = Int(
                raw.loadUnaligned(fromByteOffset: offsetsStart + header.iconCount * 4, as: UInt32.self).littleEndian
            )
            guard firstOffset == 0, lastOffset == header.nameBytesLength else {
                throw HugeIconArchiveError.invalidNameOffsets
            }
            for chunkIndex in 0..<header.chunkCount {
                let entryBase = tableStart + chunkIndex * chunkEntrySize
                let compOffset = Int(raw.loadUnaligned(fromByteOffset: entryBase, as: UInt32.self).littleEndian)
                let compLen = Int(raw.loadUnaligned(fromByteOffset: entryBase + 4, as: UInt32.self).littleEndian)
                let rawLen = Int(raw.loadUnaligned(fromByteOffset: entryBase + 8, as: UInt32.self).littleEndian)
                let (spanEnd, spanOverflow) = compOffset.addingReportingOverflow(compLen)
                let (endOffset, endOverflow) = payloadsStart.addingReportingOverflow(spanEnd)
                guard !spanOverflow, !endOverflow,
                      compOffset >= 0, compLen >= 0,
                      endOffset <= data.count,
                      rawLen >= 0, rawLen <= maxUncompressedChunkBytes
                else {
                    throw HugeIconArchiveError.invalidChunkBounds(chunkIndex)
                }
            }
        }
    }

    func chunkDescriptor(at chunkIndex: Int) -> ChunkDescriptor {
        data.withUnsafeBytes { raw in
            let entryBase = chunkTableStart + chunkIndex * Self.chunkEntrySize
            let offset = Int(raw.loadUnaligned(fromByteOffset: entryBase, as: UInt32.self).littleEndian)
            let compressed = Int(raw.loadUnaligned(fromByteOffset: entryBase + 4, as: UInt32.self).littleEndian)
            let uncompressed = Int(raw.loadUnaligned(fromByteOffset: entryBase + 8, as: UInt32.self).littleEndian)
            return ChunkDescriptor(
                compressedOffset: offset,
                compressedLength: compressed,
                uncompressedLength: uncompressed
            )
        }
    }

    func compareName(
        at index: Int,
        to target: UnsafeBufferPointer<UInt8>,
        in raw: UnsafeRawBufferPointer
    ) -> Int {
        let start = Int(raw.loadUnaligned(fromByteOffset: nameOffsetsStart + index * 4, as: UInt32.self).littleEndian)
        let end = Int(
            raw.loadUnaligned(fromByteOffset: nameOffsetsStart + (index + 1) * 4, as: UInt32.self).littleEndian
        )
        guard start <= end, end <= nameBytesLength else { return -1 }
        let length = end - start
        let sharedLength = min(length, target.count)
        if sharedLength > 0, let rawBase = raw.baseAddress, let targetBase = target.baseAddress {
            let order = Int(memcmp(rawBase.advanced(by: nameBytesStart + start), targetBase, sharedLength))
            if order != 0 { return order }
        }
        if length == target.count { return 0 }
        return length < target.count ? -1 : 1
    }

    func skipIconRecord(in raw: UnsafeRawBufferPointer, from start: Int, chunkIndex: Int) throws -> Int {
        guard start + 2 <= raw.count else {
            throw HugeIconArchiveError.corruptChunkRecord(chunkIndex)
        }
        let primitiveCount = Int(raw.loadUnaligned(fromByteOffset: start, as: UInt16.self).littleEndian)
        var cursor = start + 2
        for _ in 0..<primitiveCount {
            guard cursor + 3 <= raw.count else {
                throw HugeIconArchiveError.corruptChunkRecord(chunkIndex)
            }
            let flags = raw[cursor]
            let pathLength = Int(raw.loadUnaligned(fromByteOffset: cursor + 1, as: UInt16.self).littleEndian)
            let headerBytes = (flags & Self.customStrokeWidthFlag) != 0 ? 11 : 3
            let nextCursor = cursor + headerBytes + pathLength
            guard nextCursor <= raw.count else {
                throw HugeIconArchiveError.corruptChunkRecord(chunkIndex)
            }
            cursor = nextCursor
        }
        return cursor
    }

    func readIconRecord(
        in raw: UnsafeRawBufferPointer,
        from start: Int,
        chunkIndex: Int
    ) throws -> [HugeIconCatalog.Primitive] {
        guard start + 2 <= raw.count else {
            throw HugeIconArchiveError.corruptChunkRecord(chunkIndex)
        }
        let primitiveCount = Int(raw.loadUnaligned(fromByteOffset: start, as: UInt16.self).littleEndian)
        var cursor = start + 2
        var primitives: [HugeIconCatalog.Primitive] = []
        primitives.reserveCapacity(min(primitiveCount, (raw.count - cursor) / 3))
        for _ in 0..<primitiveCount {
            guard cursor + 3 <= raw.count else {
                throw HugeIconArchiveError.corruptChunkRecord(chunkIndex)
            }
            let flags = raw[cursor]
            guard let mode = HugeIconCatalog.PaintMode(rawValue: Int(flags & 0x03)) else {
                throw HugeIconArchiveError.corruptChunkRecord(chunkIndex)
            }
            let pathLength = Int(raw.loadUnaligned(fromByteOffset: cursor + 1, as: UInt16.self).littleEndian)
            cursor += 3
            let strokeWidth: CGFloat
            if (flags & Self.customStrokeWidthFlag) != 0 {
                guard cursor + 8 <= raw.count else {
                    throw HugeIconArchiveError.corruptChunkRecord(chunkIndex)
                }
                let bits = raw.loadUnaligned(fromByteOffset: cursor, as: UInt64.self).littleEndian
                strokeWidth = CGFloat(Double(bitPattern: bits))
                guard strokeWidth.isFinite, strokeWidth > 0 else {
                    throw HugeIconArchiveError.corruptChunkRecord(chunkIndex)
                }
                cursor += 8
            } else {
                strokeWidth = Self.defaultStrokeWidth
            }
            guard cursor + pathLength <= raw.count,
                  let base = raw.baseAddress?.assumingMemoryBound(to: UInt8.self)
            else {
                throw HugeIconArchiveError.corruptChunkRecord(chunkIndex)
            }
            let slice = UnsafeBufferPointer(start: base.advanced(by: cursor), count: pathLength)
            guard let pathString = String(bytes: slice, encoding: .utf8) else {
                throw HugeIconArchiveError.corruptChunkRecord(chunkIndex)
            }
            cursor += pathLength
            primitives.append(HugeIconCatalog.Primitive(path: pathString, mode: mode, strokeWidth: strokeWidth))
        }
        return primitives
    }
}
