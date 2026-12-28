package com.memrynote.app.conformance

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.testing.VectorFiles
import com.memrynote.app.testing.assertEveryCase
import com.memrynote.core.compressPayload
import com.memrynote.core.decompressPayload
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

// A failure here is a protocol question first; the committed vector is the last suspect.
@RunWith(AndroidJUnit4::class)
class RecordEnvelopeConformanceTest {
    private val file: RecordEnvelopeVectors by lazy { VectorFiles.load("record-envelope") }

    @Test
    fun compressionStage() {
        assertEveryCase(file.cases, { it.name }) { testCase ->
            val content = testCase.input.contentUtf8.encodeToByteArray()
            val framed = compressPayload(content)
            assertEquals(testCase.expected.compressedHex, framed.toHexString())
            assertArrayEquals(content, decompressPayload(framed))
        }
    }
}
