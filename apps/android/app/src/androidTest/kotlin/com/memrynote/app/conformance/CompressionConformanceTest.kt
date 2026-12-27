package com.memrynote.app.conformance

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.testing.VectorFiles
import com.memrynote.app.testing.assertEveryCase
import com.memrynote.core.CompressException
import com.memrynote.core.compressPayload
import com.memrynote.core.decompressPayload
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

// A failure here is a protocol question first; the committed vector is the last suspect.
@RunWith(AndroidJUnit4::class)
class CompressionConformanceTest {
    private val file: CompressionVectors by lazy { VectorFiles.load("compression") }

    @Test
    fun frames() {
        assertEveryCase(file.cases, { it.name }) { testCase ->
            val input = testCase.inputHex.hexToByteArray()
            assertEquals(testCase.inputBytes, input.size)

            val framed = compressPayload(input)
            assertEquals(testCase.expectedFrameHex, framed.toHexString())

            testCase.expectedFlag?.let { flag ->
                assertEquals(flag, framed[0].toInt() and BYTE_MASK)
                if (flag == ZLIB_FLAG) {
                    assertEquals(ZLIB_HEADER_0, framed[1].toInt() and BYTE_MASK)
                    assertEquals(ZLIB_HEADER_1, framed[2].toInt() and BYTE_MASK)
                }
            }

            assertEquals(testCase.expectedInflatedHex, decompressPayload(framed).toHexString())
        }
    }

    @Test
    fun readerTolerance() {
        assertEveryCase(file.readerCases, { it.name }) { testCase ->
            assertEquals(
                testCase.expectedInflatedHex,
                decompressPayload(testCase.frameHex.hexToByteArray()).toHexString()
            )
        }
    }

    @Test
    fun rejectedFrames() {
        assertEveryCase(file.errorCases, { it.name }) { testCase ->
            val frame = testCase.frameHex.hexToByteArray()
            if (testCase.name.contains("truncated")) {
                try {
                    decompressPayload(frame)
                    fail("expected IncompleteDeflateStream")
                } catch (_: CompressException.IncompleteDeflateStream) {
                    // Expected: truncated deflate stream must fail closed.
                }
            } else {
                try {
                    decompressPayload(frame)
                    fail("expected CompressException")
                } catch (_: CompressException) {
                    // Expected.
                }
            }
        }
    }

    @Test
    fun caseCount() {
        val total = file.cases.size + file.readerCases.size + file.errorCases.size
        assertEquals(file.meta.caseCount, total)
    }

    companion object {
        private const val BYTE_MASK = 0xff
        private const val ZLIB_FLAG = 1
        private const val ZLIB_HEADER_0 = 0x78
        private const val ZLIB_HEADER_1 = 0x9c
    }
}
