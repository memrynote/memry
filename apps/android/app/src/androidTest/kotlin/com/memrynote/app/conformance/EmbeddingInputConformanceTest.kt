package com.memrynote.app.conformance

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.memrynote.app.testing.VectorFiles
import com.memrynote.core.embeddingInputConformance
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

// A failure here is a protocol question first; the committed vector is the last suspect.
@RunWith(AndroidJUnit4::class)
class EmbeddingInputConformanceTest {
    private val parsed: Pair<JsonObject, JsonObject> by lazy {
        val text = VectorFiles.text("embedding-input")
        val file = VectorFiles.json.parseToJsonElement(text).jsonObject
        val out = VectorFiles.json.parseToJsonElement(embeddingInputConformance(text)).jsonObject
        file to out
    }

    @Test
    fun everyNoteShapesAsDesktopDoes() {
        checkSection(key = "cases", minCount = MIN_CASES)
    }

    @Test
    fun everyQueryShapesAsDesktopDoes() {
        checkSection(key = "queries", minCount = MIN_QUERIES)
    }

    private fun checkSection(key: String, minCount: Int) {
        val (file, out) = parsed
        val expected = file[key]?.jsonArray.orEmpty()
        val actual = out[key]?.jsonArray.orEmpty()
        assertTrue(
            "expected at least $minCount $key, found ${expected.size}",
            expected.size >= minCount
        )

        val failures = mutableListOf<String>()
        if (expected.size != actual.size) {
            failures.add("${expected.size} cases, ${actual.size} results")
        }
        for (i in 0 until minOf(expected.size, actual.size)) {
            val want = expected[i].jsonObject
            val got = actual[i].jsonObject
            val wantValue = want["expected"] ?: JsonNull
            val gotValue = got["actual"] ?: JsonNull
            if (wantValue != gotValue) {
                val name = (want["name"] as? JsonPrimitive)?.contentOrNull.orEmpty()
                val pins = (want["pins"] as? JsonPrimitive)?.contentOrNull.orEmpty()
                failures.add("$name: $pins")
            }
        }
        assertTrue(failures.joinToString("\n"), failures.isEmpty())
    }

    companion object {
        private const val MIN_CASES = 20
        private const val MIN_QUERIES = 5
    }
}
