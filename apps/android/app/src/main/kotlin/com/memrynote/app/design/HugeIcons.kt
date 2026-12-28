@file:Suppress("MatchingDeclarationName")

package com.memrynote.app.design

import android.content.Context
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalContext
import com.memrynote.app.core.ErrorCode
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import java.io.IOException
import java.util.Locale

private const val ICON_SUFFIX = "Icon"
private const val ASCII_LIMIT = 0x80
private const val ASCII_CASE_BIT = 0x20
private const val DISPLAY_NAME_PADDING = 8
private const val HUGEICON_VIEWPORT = 24f

@Suppress("TooManyFunctions")
object HugeIconCatalog {
    data class CompiledPrimitive(val path: Path, val mode: HugeIconArchive.PaintMode, val strokeWidth: Float)

    private data class ChunkEntry(val chunkIndex: Int, val bytes: ByteArray)

    private data class SearchEntry(val name: String, val searchable: String)

    private class Store(val archive: HugeIconArchive?) {
        var names: List<String>? = null
        var searchIndex: List<SearchEntry>? = null
        val chunkCache = ArrayList<ChunkEntry>(MAX_CACHED_CHUNKS)
        val compiled = LinkedHashMap<String, List<CompiledPrimitive>>(MAX_COMPILED_ICONS, 0.75f, true)
    }

    private const val ASSET_NAME = "hugeicons.bin"
    private const val MAX_CACHED_CHUNKS = 8
    private const val MAX_COMPILED_ICONS = 512

    private val lock = Any()
    private var defaultStore: Store? = null
    private val whitespaceRegex = Regex("\\s+")

    fun ensureLoaded(context: Context) {
        val alreadyLoaded = synchronized(lock) { defaultStore != null }
        if (alreadyLoaded) return
        val archive = openAssetArchive(context.applicationContext)
        synchronized(lock) {
            if (defaultStore == null) {
                defaultStore = Store(archive)
            }
        }
    }

    internal fun loadBytesForTesting(bytes: ByteArray) {
        val archive = HugeIconArchive(bytes)
        synchronized(lock) {
            defaultStore = Store(archive)
        }
    }

    fun hasIcon(name: String, context: Context? = null): Boolean = resolveArchive(context)?.iconIndex(name) != null

    fun rawPrimitives(name: String, context: Context? = null): List<HugeIconArchive.Primitive>? {
        val archive = resolveArchive(context)
        val iconIndex = archive?.iconIndex(name)
        val location = iconIndex?.let { archive.chunkLocation(it) }
        val chunkBytes = if (archive != null && location != null) loadChunkBytes(archive, location.chunkIndex) else null
        return if (archive != null && location != null && chunkBytes != null) {
            decodeSafe(archive, chunkBytes, location)
        } else {
            null
        }
    }

    fun compiledPrimitives(name: String, context: Context? = null): List<CompiledPrimitive>? {
        val cached = synchronized(lock) { defaultStore?.compiled?.get(name) }
        return cached ?: rawPrimitives(name, context)?.map(::compilePrimitive)?.also { storeCompiled(name, it) }
    }

    fun allNames(context: Context? = null): List<String> {
        val cached = synchronized(lock) { defaultStore?.names }
        if (cached != null) return cached
        val loaded = resolveArchive(context)?.allNames().orEmpty()
        return synchronized(lock) {
            val store = defaultStore
            if (store == null) {
                loaded
            } else {
                store.names ?: loaded.also { store.names = it }
            }
        }
    }

    fun search(query: String, context: Context? = null): List<String> {
        val words = query.lowercase(Locale.ROOT).split(whitespaceRegex).filter { it.isNotEmpty() }
        if (words.isEmpty()) return allNames(context)
        val index = loadSearchIndex(context)
        return index.filter { entry -> words.all { word -> entry.searchable.contains(word) } }.map { it.name }
    }

    fun displayName(iconName: String): String = formatDisplayName(iconName)

    fun clearCache() {
        synchronized(lock) {
            defaultStore = null
        }
    }

    private fun resolveArchive(context: Context?): HugeIconArchive? {
        val existing = synchronized(lock) { defaultStore }
        return if (existing != null) {
            existing.archive
        } else if (context != null) {
            ensureLoaded(context)
            synchronized(lock) { defaultStore?.archive }
        } else {
            null
        }
    }

    private fun openAssetArchive(context: Context): HugeIconArchive? = try {
        val bytes = context.assets.open(ASSET_NAME).use { it.readBytes() }
        HugeIconArchive(bytes)
    } catch (error: HugeIconArchiveException) {
        Log.`interface`.error("hugeicons archive invalid", LogDetail.Code(ErrorCode("hugeicons_archive")))
        Log.`interface`.debug("hugeicons archive error code", LogDetail.Count(error.code))
        null
    } catch (_: IOException) {
        Log.`interface`.error("hugeicons archive missing")
        null
    }

    private fun loadChunkBytes(archive: HugeIconArchive, chunkIndex: Int): ByteArray? {
        val cached =
            synchronized(lock) {
                val cache = defaultStore?.chunkCache
                val hitIndex = cache?.indexOfFirst { it.chunkIndex == chunkIndex } ?: -1
                if (cache != null && hitIndex >= 0) {
                    val entry = cache.removeAt(hitIndex)
                    cache.add(entry)
                    entry.bytes
                } else {
                    null
                }
            }
        if (cached != null) return cached
        val bytes = decompressChunkSafe(archive, chunkIndex)
        if (bytes != null) {
            cacheChunkBytes(chunkIndex, bytes)
        }
        return bytes
    }

    private fun decompressChunkSafe(archive: HugeIconArchive, chunkIndex: Int): ByteArray? = try {
        archive.decompressChunk(chunkIndex)
    } catch (_: HugeIconArchiveException) {
        Log.`interface`.error("hugeicons chunk decompress failed", LogDetail.Count(chunkIndex))
        null
    }

    private fun decodeSafe(
        archive: HugeIconArchive,
        chunkBytes: ByteArray,
        location: HugeIconArchive.ChunkLocation
    ): List<HugeIconArchive.Primitive>? = try {
        archive.decodePrimitives(chunkBytes, location.chunkIndex, location.localIndex).takeIf { it.isNotEmpty() }
    } catch (_: HugeIconArchiveException) {
        Log.`interface`.error("hugeicons chunk record decode failed", LogDetail.Count(location.chunkIndex))
        null
    }

    private fun cacheChunkBytes(chunkIndex: Int, bytes: ByteArray) {
        synchronized(lock) {
            val cache = defaultStore?.chunkCache ?: return
            cache.removeAll { it.chunkIndex == chunkIndex }
            cache.add(ChunkEntry(chunkIndex = chunkIndex, bytes = bytes))
            if (cache.size > MAX_CACHED_CHUNKS) {
                cache.removeAt(0)
            }
        }
    }

    private fun storeCompiled(name: String, parsed: List<CompiledPrimitive>) {
        synchronized(lock) {
            val store = defaultStore ?: return
            if (store.compiled.size >= MAX_COMPILED_ICONS && !store.compiled.containsKey(name)) {
                store.compiled.keys.firstOrNull()?.let(store.compiled::remove)
            }
            store.compiled[name] = parsed
        }
    }

    private fun compilePrimitive(primitive: HugeIconArchive.Primitive): CompiledPrimitive {
        val path =
            try {
                PathParser().parsePathString(primitive.path).toPath()
            } catch (_: IllegalArgumentException) {
                Path()
            }
        return CompiledPrimitive(path = path, mode = primitive.mode, strokeWidth = primitive.strokeWidth)
    }

    private fun loadSearchIndex(context: Context?): List<SearchEntry> {
        val cached = synchronized(lock) { defaultStore?.searchIndex }
        if (cached != null) return cached
        val built =
            allNames(context).map { name ->
                SearchEntry(
                    name = name,
                    searchable = formatAsciiLower(name) ?: formatDisplayName(name).lowercase(Locale.ROOT)
                )
            }
        return synchronized(lock) {
            val store = defaultStore
            if (store == null) {
                built
            } else {
                store.searchIndex ?: built.also { store.searchIndex = it }
            }
        }
    }
}

private fun formatDisplayName(iconName: String): String {
    val stripped = if (iconName.endsWith(ICON_SUFFIX)) iconName.dropLast(ICON_SUFFIX.length) else iconName
    if (stripped.isEmpty()) return iconName
    val out = StringBuilder(stripped.length + DISPLAY_NAME_PADDING)
    for (index in stripped.indices) {
        if (index > 0 && isWordBoundary(stripped[index - 1], stripped[index], stripped.getOrNull(index + 1))) {
            out.append(' ')
        }
        out.append(stripped[index])
    }
    return if (out.isEmpty()) iconName else out.toString()
}

private fun formatAsciiLower(iconName: String): String? {
    if (iconName.any { it.code >= ASCII_LIMIT }) return null
    val end = if (iconName.endsWith(ICON_SUFFIX)) iconName.length - ICON_SUFFIX.length else iconName.length
    return if (end <= 0) {
        iconName.lowercase(Locale.ROOT)
    } else {
        buildAsciiLower(iconName, end)
    }
}

private fun buildAsciiLower(iconName: String, end: Int): String {
    val out = StringBuilder(end + DISPLAY_NAME_PADDING)
    for (index in 0 until end) {
        val current = iconName[index]
        val next = if (index + 1 < end) iconName[index + 1] else null
        if (index > 0 && isWordBoundary(iconName[index - 1], current, next)) {
            out.append(' ')
        }
        out.append(if (current in 'A'..'Z') (current.code or ASCII_CASE_BIT).toChar() else current)
    }
    return out.toString()
}

private fun isWordBoundary(prev: Char, current: Char, next: Char?): Boolean {
    val camel = prev.isLowerCase() && current.isUpperCase()
    val acronym = prev.isUpperCase() && current.isUpperCase() && next?.isLowerCase() == true
    val letterDigit = prev.isLetter() && current.isDigit()
    val digitLetter = prev.isDigit() && current.isLetter()
    return camel || acronym || letterDigit || digitLetter
}

@Composable
fun HugeIconView(name: String, tint: Color, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val primitives = remember(name, context) { HugeIconCatalog.compiledPrimitives(name, context) }
    if (primitives.isNullOrEmpty()) return
    Canvas(modifier = modifier.aspectRatio(1f)) {
        val side = minOf(size.width, size.height)
        if (side <= 0f) return@Canvas
        val scale = side / HUGEICON_VIEWPORT
        val offsetX = (size.width - side) / 2f
        val offsetY = (size.height - side) / 2f
        withTransform({
            translate(left = offsetX, top = offsetY)
            scale(scaleX = scale, scaleY = scale, pivot = Offset.Zero)
        }) {
            for (primitive in primitives) {
                val stroke =
                    Stroke(
                        width = primitive.strokeWidth,
                        cap = StrokeCap.Round,
                        join = StrokeJoin.Round
                    )
                when (primitive.mode) {
                    HugeIconArchive.PaintMode.STROKE -> drawPath(path = primitive.path, color = tint, style = stroke)

                    HugeIconArchive.PaintMode.FILL -> drawPath(path = primitive.path, color = tint)

                    HugeIconArchive.PaintMode.FILL_AND_STROKE -> {
                        drawPath(path = primitive.path, color = tint)
                        drawPath(path = primitive.path, color = tint, style = stroke)
                    }
                }
            }
        }
    }
}
