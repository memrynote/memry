package com.memrynote.app.app.links

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.time.LocalDate

internal object AppLinkCodec {
    private const val DATE_KEY_LENGTH = 10
    private const val DATE_YEAR_END = 4
    private const val DATE_MONTH_START = 5
    private const val DATE_MONTH_END = 7
    private const val DATE_DAY_START = 8
    private val DATE_DIGIT_INDICES = intArrayOf(0, 1, 2, 3, 5, 6, 8, 9)

    fun isValidDateKey(value: String): Boolean {
        val hasShape =
            value.length == DATE_KEY_LENGTH &&
                value[DATE_YEAR_END] == '-' &&
                value[DATE_MONTH_END] == '-' &&
                DATE_DIGIT_INDICES.all { value[it] in '0'..'9' }
        val year = if (hasShape) value.substring(0, DATE_YEAR_END).toIntOrNull() else null
        val month = if (hasShape) value.substring(DATE_MONTH_START, DATE_MONTH_END).toIntOrNull() else null
        val day = if (hasShape) value.substring(DATE_DAY_START, DATE_KEY_LENGTH).toIntOrNull() else null
        return year != null && month != null && day != null && isValidGregorianDate(year, month, day)
    }

    fun decodeSegments(rawPath: String): List<String>? {
        if (rawPath.isEmpty()) return emptyList()
        val parts = rawPath.split('/').filter { it.isNotEmpty() }
        val decoded = ArrayList<String>(parts.size)
        var valid = true
        for (part in parts) {
            val value = PercentCodec.decodeStrict(part)
            if (value.isNullOrEmpty()) {
                valid = false
                break
            }
            decoded.add(value)
        }
        return if (valid) decoded else null
    }

    fun decodeQuery(rawQuery: String?): List<Pair<String, String?>>? {
        if (rawQuery.isNullOrEmpty()) return emptyList()
        val pairs = rawQuery.split('&').filter { it.isNotEmpty() }
        val items = ArrayList<Pair<String, String?>>(pairs.size)
        var valid = true
        for (pair in pairs) {
            val decoded = decodeQueryPair(pair)
            if (decoded == null) {
                valid = false
                break
            }
            items.add(decoded)
        }
        return if (valid) items else null
    }

    fun encodePathSegment(value: String): String = PercentCodec.encodePathSegment(value)

    fun encodeQueryComponent(value: String): String = PercentCodec.encodeQueryComponent(value)

    private fun decodeQueryPair(pair: String): Pair<String, String?>? {
        val eq = pair.indexOf('=')
        return if (eq < 0) {
            PercentCodec.decodeStrict(pair)?.let { it to null }
        } else {
            val name = PercentCodec.decodeStrict(pair.substring(0, eq))
            val value = PercentCodec.decodeStrict(pair.substring(eq + 1))
            if (name != null && value != null) name to value else null
        }
    }

    @Suppress("SwallowedException")
    private fun isValidGregorianDate(year: Int, month: Int, day: Int): Boolean = try {
        LocalDate.of(year, month, day)
        true
    } catch (_: java.time.DateTimeException) {
        false
    }
}

private object PercentCodec {
    private const val HEX_RADIX = 16
    private const val BYTE_MASK = 0xFF
    private const val HIGH_NIBBLE_SHIFT = 4
    private const val LOW_NIBBLE_MASK = 0x0F
    private const val PERCENT_ESCAPE_LENGTH = 3
    private val HEX_DIGITS = "0123456789ABCDEF".toCharArray()
    private val PATH_SUB_DELIMS: Set<Int> =
        setOf('!', '$', '&', '\'', '(', ')', '*', '+', ',', ';', '=', ':', '@').mapTo(HashSet()) { it.code }
    private val QUERY_SUB_DELIMS: Set<Int> =
        setOf(':', '@', '!', '$', '\'', '(', ')', '*', ',', ';').mapTo(HashSet()) { it.code }

    fun encodePathSegment(value: String): String = encode(value) { isUnreserved(it) || it in PATH_SUB_DELIMS }

    fun encodeQueryComponent(value: String): String = encode(value) { isUnreserved(it) || it in QUERY_SUB_DELIMS }

    fun decodeStrict(input: String): String? {
        val out = ByteArray(input.toByteArray(Charsets.UTF_8).size)
        var outLen = 0
        var i = 0
        var malformed = false
        while (i < input.length) {
            val ch = input[i]
            if (ch == '%') {
                val decodedByte = decodeHexEscape(input, i)
                if (decodedByte == null) {
                    malformed = true
                    break
                }
                out[outLen++] = decodedByte
                i += PERCENT_ESCAPE_LENGTH
            } else {
                val bytes = ch.toString().toByteArray(Charsets.UTF_8)
                bytes.copyInto(out, destinationOffset = outLen)
                outLen += bytes.size
                i += 1
            }
        }
        return if (malformed) null else decodeUtf8Strict(out, outLen)
    }

    private fun decodeHexEscape(input: String, index: Int): Byte? {
        if (index + 2 >= input.length) return null
        val hi = input[index + 1].digitToIntOrNull(HEX_RADIX)
        val lo = input[index + 2].digitToIntOrNull(HEX_RADIX)
        return if (hi != null && lo != null) ((hi shl HIGH_NIBBLE_SHIFT) or lo).toByte() else null
    }

    private fun decodeUtf8Strict(bytes: ByteArray, length: Int): String? {
        val decoder =
            Charsets.UTF_8
                .newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
        return try {
            decoder.decode(ByteBuffer.wrap(bytes, 0, length)).toString()
        } catch (_: CharacterCodingException) {
            null
        }
    }

    private fun encode(value: String, allowed: (Int) -> Boolean): String {
        val bytes = value.toByteArray(Charsets.UTF_8)
        val sb = StringBuilder(bytes.size)
        for (rawByte in bytes) {
            val b = rawByte.toInt() and BYTE_MASK
            if (allowed(b)) {
                sb.append(b.toChar())
            } else {
                sb.append('%')
                sb.append(HEX_DIGITS[b ushr HIGH_NIBBLE_SHIFT])
                sb.append(HEX_DIGITS[b and LOW_NIBBLE_MASK])
            }
        }
        return sb.toString()
    }

    private fun isUnreserved(b: Int): Boolean = b in 'A'.code..'Z'.code ||
        b in 'a'.code..'z'.code ||
        b in '0'.code..'9'.code ||
        b == '-'.code ||
        b == '.'.code ||
        b == '_'.code ||
        b == '~'.code
}
