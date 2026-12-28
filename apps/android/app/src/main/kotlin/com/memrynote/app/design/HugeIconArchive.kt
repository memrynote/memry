package com.memrynote.app.design

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.DataFormatException
import java.util.zip.Inflater

sealed class HugeIconArchiveException(val code: Int) : Exception() {
    class FileTooSmall : HugeIconArchiveException(CODE_FILE_TOO_SMALL)

    class InvalidMagic : HugeIconArchiveException(CODE_INVALID_MAGIC)

    class InvalidHeader : HugeIconArchiveException(CODE_INVALID_HEADER)

    class TruncatedSection : HugeIconArchiveException(CODE_TRUNCATED_SECTION)

    class InvalidNameOffsets : HugeIconArchiveException(CODE_INVALID_NAME_OFFSETS)

    class InvalidChunkBounds(val chunkIndex: Int) : HugeIconArchiveException(CODE_INVALID_CHUNK_BOUNDS)

    class DecompressionFailed(val chunkIndex: Int) : HugeIconArchiveException(CODE_DECOMPRESSION_FAILED)

    class CorruptChunkRecord(val chunkIndex: Int) : HugeIconArchiveException(CODE_CORRUPT_CHUNK_RECORD)

    companion object {
        const val CODE_FILE_TOO_SMALL = 1
        const val CODE_INVALID_MAGIC = 2
        const val CODE_INVALID_HEADER = 3
        const val CODE_TRUNCATED_SECTION = 4
        const val CODE_INVALID_NAME_OFFSETS = 5
        const val CODE_INVALID_CHUNK_BOUNDS = 6
        const val CODE_DECOMPRESSION_FAILED = 7
        const val CODE_CORRUPT_CHUNK_RECORD = 8
    }
}

@Suppress("TooManyFunctions")
class HugeIconArchive(private val data: ByteArray) {
    enum class PaintMode(val wireValue: Int) {
        STROKE(0),
        FILL(1),
        FILL_AND_STROKE(2);

        companion object {
            fun fromWire(value: Int): PaintMode? = when (value) {
                0 -> STROKE
                1 -> FILL
                2 -> FILL_AND_STROKE
                else -> null
            }
        }
    }

    data class Primitive(val path: String, val mode: PaintMode, val strokeWidth: Float)

    data class ChunkLocation(val chunkIndex: Int, val localIndex: Int)

    private data class Header(val iconCount: Int, val chunkSize: Int, val chunkCount: Int, val nameBytesLength: Int)

    private data class ChunkDescriptor(
        val compressedOffset: Int,
        val compressedLength: Int,
        val uncompressedLength: Int
    )

    val iconCount: Int
    val chunkSize: Int
    val chunkCount: Int
    private val nameOffsetsStart: Int
    private val nameBytesStart: Int
    private val nameBytesLength: Int
    private val chunkTableStart: Int
    private val payloadsStart: Int

    init {
        if (data.size < HEADER_SIZE) throw HugeIconArchiveException.FileTooSmall()
        val header = parseHeader(data)
        val offsetsStart = HEADER_SIZE.toLong()
        val offsetsByteCount = (header.iconCount.toLong() + 1L) * UINT32_BYTES
        val namesStart = offsetsStart + offsetsByteCount
        val tableStart = namesStart + header.nameBytesLength.toLong()
        val tableByteCount = header.chunkCount.toLong() * CHUNK_ENTRY_SIZE
        val chunksStart = tableStart + tableByteCount
        if (chunksStart > data.size.toLong() || chunksStart > Int.MAX_VALUE.toLong()) {
            throw HugeIconArchiveException.TruncatedSection()
        }

        validateDirectory(
            data = data,
            header = header,
            offsetsStart = offsetsStart.toInt(),
            tableStart = tableStart.toInt(),
            payloadsStart = chunksStart.toInt()
        )

        iconCount = header.iconCount
        chunkSize = header.chunkSize
        chunkCount = header.chunkCount
        nameOffsetsStart = offsetsStart.toInt()
        nameBytesStart = namesStart.toInt()
        nameBytesLength = header.nameBytesLength
        chunkTableStart = tableStart.toInt()
        payloadsStart = chunksStart.toInt()
    }

    fun iconIndex(name: String): Int? {
        val target = name.toByteArray(Charsets.UTF_8)
        var low = 0
        var high = iconCount - 1
        var found: Int? = null
        while (low <= high && found == null) {
            val mid = low + (high - low) / 2
            val order = compareName(mid, target)
            when {
                order == 0 -> found = mid
                order < 0 -> low = mid + 1
                else -> high = mid - 1
            }
        }
        return found
    }

    fun allNames(): List<String> {
        if (iconCount == 0) return emptyList()
        val result = ArrayList<String>(iconCount)
        for (index in 0 until iconCount) {
            val start = readU32Int(data, nameOffsetsStart + index * UINT32_BYTES)
            val end = readU32Int(data, nameOffsetsStart + (index + 1) * UINT32_BYTES)
            if (start < 0 || end < start || end > nameBytesLength) break
            result.add(String(data, nameBytesStart + start, end - start, Charsets.UTF_8))
        }
        return result
    }

    fun chunkLocation(iconIndex: Int): ChunkLocation = ChunkLocation(
        chunkIndex = iconIndex / chunkSize,
        localIndex = iconIndex % chunkSize
    )

    fun decompressChunk(chunkIndex: Int): ByteArray {
        requireChunkBounds(chunkIndex in 0 until chunkCount, chunkIndex)
        val descriptor = chunkDescriptor(chunkIndex)
        val start = payloadsStart.toLong() + descriptor.compressedOffset.toLong()
        val end = start + descriptor.compressedLength.toLong()
        requireChunkBounds(!isChunkBoundsInvalid(start, end, descriptor.uncompressedLength), chunkIndex)
        if (descriptor.uncompressedLength == 0) return ByteArray(0)
        return inflateRaw(start.toInt(), descriptor.compressedLength, descriptor.uncompressedLength, chunkIndex)
    }

    private fun isChunkBoundsInvalid(start: Long, end: Long, uncompressedLength: Int): Boolean {
        val outOfRange = start < payloadsStart.toLong() || end > data.size.toLong()
        val badOutput = uncompressedLength < 0 || uncompressedLength > MAX_UNCOMPRESSED_CHUNK_BYTES
        return outOfRange || badOutput
    }

    private fun inflateRaw(start: Int, compressedLength: Int, uncompressedLength: Int, chunkIndex: Int): ByteArray {
        val output = ByteArray(uncompressedLength)
        val inflater = Inflater(true)
        try {
            inflater.setInput(data, start, compressedLength)
            var total = 0
            while (total < output.size && !inflater.finished()) {
                val written = inflater.inflate(output, total, output.size - total)
                if (written == 0 && (inflater.needsInput() || inflater.needsDictionary())) break
                total += written
            }
            if (total != output.size || !inflater.finished()) {
                throw HugeIconArchiveException.DecompressionFailed(chunkIndex)
            }
            return output
        } catch (_: DataFormatException) {
            throw HugeIconArchiveException.DecompressionFailed(chunkIndex)
        } finally {
            inflater.end()
        }
    }

    fun decodePrimitives(chunkBytes: ByteArray, chunkIndex: Int, localIndex: Int): List<Primitive> {
        if (chunkIndex < 0 || chunkIndex >= chunkCount) {
            throw HugeIconArchiveException.InvalidChunkBounds(chunkIndex)
        }
        val countInChunk = minOf(chunkSize, iconCount - chunkIndex * chunkSize)
        if (localIndex < 0 || localIndex >= countInChunk) {
            throw HugeIconArchiveException.CorruptChunkRecord(chunkIndex)
        }
        var cursor = 0
        repeat(localIndex) {
            cursor = skipIconRecord(chunkBytes, cursor, chunkIndex)
        }
        return readIconRecord(chunkBytes, cursor, chunkIndex)
    }

    fun primitivesForIconIndex(iconIndex: Int): List<Primitive> {
        val location = chunkLocation(iconIndex)
        val bytes = decompressChunk(location.chunkIndex)
        return decodePrimitives(bytes, location.chunkIndex, location.localIndex)
    }

    private fun chunkDescriptor(chunkIndex: Int): ChunkDescriptor {
        val base = chunkTableStart + chunkIndex * CHUNK_ENTRY_SIZE
        return ChunkDescriptor(
            compressedOffset = readU32Int(data, base),
            compressedLength = readU32Int(data, base + UINT32_BYTES),
            uncompressedLength = readU32Int(data, base + UINT32_BYTES * 2)
        )
    }

    private fun compareName(index: Int, target: ByteArray): Int {
        val start = readU32Int(data, nameOffsetsStart + index * UINT32_BYTES)
        val end = readU32Int(data, nameOffsetsStart + (index + 1) * UINT32_BYTES)
        if (start < 0 || end < start || end > nameBytesLength) return -1
        val length = end - start
        val shared = minOf(length, target.size)
        val offset = nameBytesStart + start
        var diff = 0
        var i = 0
        while (i < shared && diff == 0) {
            val a = data[offset + i].toInt() and BYTE_MASK
            val b = target[i].toInt() and BYTE_MASK
            diff = a - b
            i += 1
        }
        return if (diff != 0) diff else length - target.size
    }

    private fun skipIconRecord(bytes: ByteArray, start: Int, chunkIndex: Int): Int {
        requireValidRecord(start + UINT16_BYTES <= bytes.size, chunkIndex)
        val primitiveCount = readU16(bytes, start)
        var cursor = start + UINT16_BYTES
        repeat(primitiveCount) {
            requireValidRecord(cursor + PRIMITIVE_MIN_HEADER <= bytes.size, chunkIndex)
            val flags = bytes[cursor].toInt() and BYTE_MASK
            val pathLen = readU16(bytes, cursor + 1)
            val headerBytes =
                if ((flags and CUSTOM_STROKE_WIDTH_FLAG) != 0) PRIMITIVE_FULL_HEADER else PRIMITIVE_MIN_HEADER
            val next = cursor + headerBytes + pathLen
            requireValidRecord(next <= bytes.size, chunkIndex)
            cursor = next
        }
        return cursor
    }

    private fun readIconRecord(bytes: ByteArray, start: Int, chunkIndex: Int): List<Primitive> {
        requireValidRecord(start + UINT16_BYTES <= bytes.size, chunkIndex)
        val primitiveCount = readU16(bytes, start)
        var cursor = start + UINT16_BYTES
        val primitives = ArrayList<Primitive>(minOf(primitiveCount, (bytes.size - cursor) / PRIMITIVE_MIN_HEADER))
        repeat(primitiveCount) {
            requireValidRecord(cursor + PRIMITIVE_MIN_HEADER <= bytes.size, chunkIndex)
            val flags = bytes[cursor].toInt() and BYTE_MASK
            val mode =
                PaintMode.fromWire(flags and PAINT_MODE_MASK)
                    ?: throw HugeIconArchiveException.CorruptChunkRecord(chunkIndex)
            val pathLen = readU16(bytes, cursor + 1)
            cursor += PRIMITIVE_MIN_HEADER
            val strokeWidth =
                if ((flags and CUSTOM_STROKE_WIDTH_FLAG) != 0) {
                    requireValidRecord(cursor + DOUBLE_BYTES <= bytes.size, chunkIndex)
                    val value = readDoubleLE(bytes, cursor)
                    requireValidRecord(value.isFinite() && value > 0.0, chunkIndex)
                    cursor += DOUBLE_BYTES
                    value.toFloat()
                } else {
                    DEFAULT_STROKE_WIDTH
                }
            requireValidRecord(cursor + pathLen <= bytes.size, chunkIndex)
            val path = String(bytes, cursor, pathLen, Charsets.UTF_8)
            cursor += pathLen
            primitives.add(Primitive(path = path, mode = mode, strokeWidth = strokeWidth))
        }
        return primitives
    }

    private fun requireChunkBounds(condition: Boolean, chunkIndex: Int) {
        if (!condition) throw HugeIconArchiveException.InvalidChunkBounds(chunkIndex)
    }

    private fun requireValidRecord(condition: Boolean, chunkIndex: Int) {
        if (!condition) throw HugeIconArchiveException.CorruptChunkRecord(chunkIndex)
    }

    companion object {
        private val MAGIC = byteArrayOf(0x48, 0x49, 0x43, 0x31) // "HIC1"
        private const val HEADER_SIZE = 24
        private const val CHUNK_ENTRY_SIZE = 12
        private const val UINT16_BYTES = 2
        private const val UINT32_BYTES = 4
        private const val DOUBLE_BYTES = 8
        private const val PRIMITIVE_MIN_HEADER = 3
        private const val PRIMITIVE_FULL_HEADER = 11
        private const val CUSTOM_STROKE_WIDTH_FLAG = 0x80
        private const val PAINT_MODE_MASK = 0x03
        private const val BYTE_MASK = 0xFF
        private const val BYTE_MASK_LONG = 0xFFL
        private const val SHIFT_8 = 8
        private const val SHIFT_16 = 16
        private const val SHIFT_24 = 24
        private const val BYTE_3_OFFSET = 3
        private const val HEADER_COUNT_OFFSET = 4
        private const val HEADER_CHUNK_LEN_OFFSET = 8
        private const val HEADER_CHUNKS_OFFSET = 12
        private const val HEADER_NAMES_LEN_OFFSET = 16
        private const val HEADER_RESERVED_OFFSET = 20
        private const val DEFAULT_STROKE_WIDTH = 1.5f
        const val MAX_UNCOMPRESSED_CHUNK_BYTES = 4 * 1024 * 1024

        private fun parseHeader(data: ByteArray): Header {
            for (i in MAGIC.indices) {
                if (data[i] != MAGIC[i]) throw HugeIconArchiveException.InvalidMagic()
            }
            val count = readU32Long(data, HEADER_COUNT_OFFSET)
            val chunkLen = readU32Long(data, HEADER_CHUNK_LEN_OFFSET)
            val chunks = readU32Long(data, HEADER_CHUNKS_OFFSET)
            val namesLen = readU32Long(data, HEADER_NAMES_LEN_OFFSET)
            val reserved = readU32Long(data, HEADER_RESERVED_OFFSET)
            val expectedChunks = if (count == 0L || chunkLen <= 0L) 0L else (count - 1L) / chunkLen + 1L
            if (isHeaderInvalid(count, chunkLen, chunks, namesLen, reserved) || chunks != expectedChunks) {
                throw HugeIconArchiveException.InvalidHeader()
            }
            return Header(
                iconCount = count.toInt(),
                chunkSize = chunkLen.toInt(),
                chunkCount = chunks.toInt(),
                nameBytesLength = namesLen.toInt()
            )
        }

        private fun isHeaderInvalid(
            count: Long,
            chunkLen: Long,
            chunks: Long,
            namesLen: Long,
            reserved: Long
        ): Boolean {
            val maxInt = Int.MAX_VALUE.toLong()
            val outOfBounds = count > maxInt || chunkLen > maxInt || chunks > maxInt || namesLen > maxInt
            return chunkLen <= 0L || reserved != 0L || outOfBounds
        }

        private fun validateDirectory(
            data: ByteArray,
            header: Header,
            offsetsStart: Int,
            tableStart: Int,
            payloadsStart: Int
        ) {
            val firstOffset = readU32Long(data, offsetsStart)
            val lastOffset = readU32Long(data, offsetsStart + header.iconCount * UINT32_BYTES)
            if (firstOffset != 0L || lastOffset != header.nameBytesLength.toLong()) {
                throw HugeIconArchiveException.InvalidNameOffsets()
            }
            for (chunkIndex in 0 until header.chunkCount) {
                val entryBase = tableStart + chunkIndex * CHUNK_ENTRY_SIZE
                val compOffset = readU32Long(data, entryBase)
                val compLen = readU32Long(data, entryBase + UINT32_BYTES)
                val rawLen = readU32Long(data, entryBase + UINT32_BYTES * 2)
                val endOffset = payloadsStart.toLong() + compOffset + compLen
                if (endOffset > data.size.toLong() || rawLen > MAX_UNCOMPRESSED_CHUNK_BYTES.toLong()) {
                    throw HugeIconArchiveException.InvalidChunkBounds(chunkIndex)
                }
            }
        }

        private fun readU16(bytes: ByteArray, offset: Int): Int =
            (bytes[offset].toInt() and BYTE_MASK) or ((bytes[offset + 1].toInt() and BYTE_MASK) shl SHIFT_8)

        private fun readU32Long(bytes: ByteArray, offset: Int): Long = (bytes[offset].toLong() and BYTE_MASK_LONG) or
            ((bytes[offset + 1].toLong() and BYTE_MASK_LONG) shl SHIFT_8) or
            ((bytes[offset + 2].toLong() and BYTE_MASK_LONG) shl SHIFT_16) or
            ((bytes[offset + BYTE_3_OFFSET].toLong() and BYTE_MASK_LONG) shl SHIFT_24)

        private fun readU32Int(bytes: ByteArray, offset: Int): Int = readU32Long(bytes, offset).toInt()

        private fun readDoubleLE(bytes: ByteArray, offset: Int): Double =
            ByteBuffer.wrap(bytes, offset, DOUBLE_BYTES).order(ByteOrder.LITTLE_ENDIAN).double
    }
}
