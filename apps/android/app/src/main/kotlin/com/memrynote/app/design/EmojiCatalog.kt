package com.memrynote.app.design

import android.content.Context
import android.graphics.Paint
import androidx.annotation.StringRes
import androidx.core.graphics.PaintCompat
import androidx.emoji2.text.EmojiCompat
import com.memrynote.app.R
import com.memrynote.app.core.Log
import java.io.IOException
import java.util.Locale
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json

data class EmojiCategory(val id: String, val entries: List<Entry>) {
    data class Entry(val emoji: String, val searchText: String)

    @get:StringRes
    val titleRes: Int
        get() =
            when (id) {
                "people" -> R.string.design_emoji_category_people
                "nature" -> R.string.design_emoji_category_nature
                "foods" -> R.string.design_emoji_category_foods
                "activity" -> R.string.design_emoji_category_activity
                "places" -> R.string.design_emoji_category_places
                "objects" -> R.string.design_emoji_category_objects
                "symbols" -> R.string.design_emoji_category_symbols
                "flags" -> R.string.design_emoji_category_flags
                else -> R.string.design_emoji_category_objects
            }
}

object EmojiCatalog {
    private const val ASSET_NAME = "emoji.json"
    private val json = Json { ignoreUnknownKeys = true }

    private data class CachedCatalog(val compatReady: Boolean, val categories: List<EmojiCategory>)

    private class InFlightLoad(val compatReady: Boolean, val deferred: CompletableDeferred<List<EmojiCategory>?>)

    private val cacheLock = Any()

    @Volatile
    private var cachedCatalog: CachedCatalog? = null
    private var inFlightLoad: InFlightLoad? = null

    fun cached(): List<EmojiCategory>? = cachedCatalog?.categories

    suspend fun load(
        context: Context,
        isSupported: ((String) -> Boolean)? = null,
        dispatcher: CoroutineDispatcher = Dispatchers.IO
    ): List<EmojiCategory> {
        if (isSupported != null) {
            return withContext(dispatcher) { readAndParse(context, isSupported) }
        }
        return loadCached(compatReady = ::isEmojiCompatReady) {
            withContext(dispatcher) { readAndParse(context, createDefaultGlyphChecker()) }
        }
    }

    private sealed interface LoadSlot {
        class Ready(val categories: List<EmojiCategory>) : LoadSlot

        class Waiter(val deferred: CompletableDeferred<List<EmojiCategory>?>) : LoadSlot

        class Leader(val deferred: CompletableDeferred<List<EmojiCategory>?>) : LoadSlot
    }

    internal suspend fun loadCached(
        compatReady: () -> Boolean,
        loader: suspend () -> List<EmojiCategory>
    ): List<EmojiCategory> {
        var resolved: List<EmojiCategory>? = null
        while (resolved == null) {
            val ready = compatReady()
            val fastHit = cachedCatalog?.takeIf { it.compatReady == ready }?.categories
            resolved =
                if (fastHit != null) {
                    fastHit
                } else {
                    when (val slot = acquireLoadSlot(ready)) {
                        is LoadSlot.Ready -> slot.categories
                        is LoadSlot.Waiter -> slot.deferred.await()
                        is LoadSlot.Leader -> runLeaderLoad(ready, slot.deferred, loader)
                    }
                }
        }
        return resolved
    }

    private fun acquireLoadSlot(ready: Boolean): LoadSlot = synchronized(cacheLock) {
        val cached = cachedCatalog
        val active = inFlightLoad
        when {
            cached != null && cached.compatReady == ready -> LoadSlot.Ready(cached.categories)

            active != null && active.compatReady == ready -> LoadSlot.Waiter(active.deferred)

            else -> {
                val created = CompletableDeferred<List<EmojiCategory>?>()
                inFlightLoad = InFlightLoad(compatReady = ready, deferred = created)
                LoadSlot.Leader(created)
            }
        }
    }

    internal fun clearCacheForTest() {
        synchronized(cacheLock) {
            cachedCatalog = null
            inFlightLoad = null
        }
    }

    private suspend fun runLeaderLoad(
        compatReady: Boolean,
        deferred: CompletableDeferred<List<EmojiCategory>?>,
        loader: suspend () -> List<EmojiCategory>
    ): List<EmojiCategory> {
        var result: List<EmojiCategory>? = null
        try {
            result = loader()
            if (result.isNotEmpty()) {
                synchronized(cacheLock) {
                    val current = cachedCatalog
                    if (current == null || !current.compatReady || compatReady) {
                        cachedCatalog = CachedCatalog(compatReady = compatReady, categories = result)
                    }
                }
            }
            return result
        } finally {
            synchronized(cacheLock) {
                if (inFlightLoad?.deferred === deferred) {
                    inFlightLoad = null
                }
            }
            deferred.complete(result)
        }
    }

    private fun readAndParse(context: Context, checker: (String) -> Boolean): List<EmojiCategory> = try {
        val raw = context.assets.open(ASSET_NAME).bufferedReader().use { it.readText() }
        parse(raw, checker)
    } catch (_: IOException) {
        Log.`interface`.error("the emoji list could not be read")
        emptyList()
    } catch (_: SerializationException) {
        Log.`interface`.error("the emoji list could not be read")
        emptyList()
    } catch (_: IllegalArgumentException) {
        Log.`interface`.error("the emoji list could not be read")
        emptyList()
    }

    fun parse(jsonText: String, isSupported: (String) -> Boolean = { true }): List<EmojiCategory> {
        val raw = json.decodeFromString<List<RawEmojiCategory>>(jsonText)
        return raw.mapNotNull { category ->
            val entries =
                category.emojis.mapNotNull { pair ->
                    if (pair.size == 2 && isSupported(pair[0])) {
                        EmojiCategory.Entry(emoji = pair[0], searchText = pair[1])
                    } else {
                        null
                    }
                }
            if (entries.isEmpty()) null else EmojiCategory(id = category.id, entries = entries)
        }
    }

    fun search(query: String, categories: List<EmojiCategory>): List<String> {
        val words =
            query
                .trim()
                .lowercase(Locale.ROOT)
                .split(WHITESPACE_REGEX)
                .filter { it.isNotEmpty() }
        if (words.isEmpty()) return emptyList()
        return categories
            .asSequence()
            .flatMap { it.entries.asSequence() }
            .filter { entry -> words.all { word -> entry.searchText.contains(word) } }
            .map { it.emoji }
            .toList()
    }

    private fun isEmojiCompatReady(): Boolean =
        EmojiCompat.isConfigured() && EmojiCompat.get().loadState == EmojiCompat.LOAD_STATE_SUCCEEDED

    private fun createDefaultGlyphChecker(): (String) -> Boolean {
        val compat = if (isEmojiCompatReady()) EmojiCompat.get() else null
        if (compat != null) {
            return { glyph ->
                compat.getEmojiMatch(glyph, Int.MAX_VALUE) == EmojiCompat.EMOJI_SUPPORTED
            }
        }
        val paint = Paint()
        return { glyph -> PaintCompat.hasGlyph(paint, glyph) }
    }

    @Serializable
    private data class RawEmojiCategory(val id: String, val emojis: List<List<String>>)

    private val WHITESPACE_REGEX = Regex("\\s+")
}
