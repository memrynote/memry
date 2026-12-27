package com.memrynote.app.testing

import androidx.test.platform.app.InstrumentationRegistry
import java.io.IOException
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json

object VectorFiles {
    val json: Json = Json { ignoreUnknownKeys = true }

    fun text(name: String): String {
        val assets = InstrumentationRegistry.getInstrumentation().context.assets
        return try {
            assets.open("$name.json").bufferedReader(Charsets.UTF_8).use { it.readText() }
        } catch (error: IOException) {
            throw AssertionError(
                "$name.json is not in the test APK; app/build.gradle.kts must add " +
                    "packages/contracts/test-vectors as androidTest assets",
                error
            )
        }
    }

    inline fun <reified T> load(name: String): T {
        val raw = text(name)
        return try {
            json.decodeFromString<T>(raw)
        } catch (error: SerializationException) {
            throw AssertionError("$name.json did not decode: ${error.message}", error)
        } catch (error: IllegalArgumentException) {
            throw AssertionError("$name.json did not decode: ${error.message}", error)
        }
    }
}

@Serializable
data class VectorMeta(val caseCount: Int)
