package com.memrynote.app.features.notes.blocks

import com.memrynote.core.CachedAttachment
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull

class AttachmentIntegrityCache(
    private val maxEntries: Int = DEFAULT_LIMIT,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO
) {
    private val manifestSizes = ConcurrentHashMap<String, Long>()
    private val verifiedPaths = ConcurrentHashMap<String, String>()

    fun cachedIntactPath(attachment: CachedAttachment, imagesDir: File?): String? {
        val localPath = attachment.localPath?.takeIf { it.isNotEmpty() } ?: return null
        val key = cacheKey(imagesDir, localPath, attachment.manifest)
        return verifiedPaths[key]
    }

    fun verifyIntactPath(attachment: CachedAttachment, imagesDir: File?): String? {
        val localPath = attachment.localPath?.takeIf { it.isNotEmpty() }
        return when {
            localPath == null -> null

            imagesDir == null -> localPath

            else -> {
                val file = File(imagesDir, localPath)
                val key = cacheKey(imagesDir, localPath, attachment.manifest)
                val expected = manifestSize(attachment.manifest)
                val intact = file.isFile && (expected == null || file.length() == expected)
                if (!intact) {
                    verifiedPaths.remove(key)
                } else {
                    if (verifiedPaths.size >= maxEntries && !verifiedPaths.containsKey(key)) verifiedPaths.clear()
                    verifiedPaths[key] = localPath
                }
                if (intact) localPath else null
            }
        }
    }

    suspend fun verifyAsync(attachment: CachedAttachment, imagesDir: File?): String? {
        val cached = cachedIntactPath(attachment, imagesDir)
        return when {
            cached != null -> cached
            attachment.localPath.isNullOrEmpty() -> null
            else -> withContext(ioDispatcher) { verifyIntactPath(attachment, imagesDir) }
        }
    }

    fun invalidate(attachment: CachedAttachment, imagesDir: File?) {
        val localPath = attachment.localPath?.takeIf { it.isNotEmpty() } ?: return
        verifiedPaths.remove(cacheKey(imagesDir, localPath, attachment.manifest))
    }

    fun clear() {
        manifestSizes.clear()
        verifiedPaths.clear()
    }

    private fun manifestSize(manifest: String?): Long? {
        if (manifest.isNullOrEmpty()) return null
        val cached = manifestSizes[manifest]
        return if (cached != null) {
            cached.takeIf { it >= 0L }
        } else {
            val parsed =
                try {
                    val obj = json.parseToJsonElement(manifest) as? JsonObject
                    (obj?.get("size") as? JsonPrimitive)?.longOrNull?.takeIf { it >= 0L }
                } catch (_: SerializationException) {
                    null
                } catch (_: IllegalArgumentException) {
                    null
                }
            if (manifestSizes.size >= maxEntries) manifestSizes.clear()
            manifestSizes[manifest] = parsed ?: NO_SIZE
            parsed
        }
    }

    private fun cacheKey(imagesDir: File?, localPath: String, manifest: String?): String {
        val base = imagesDir?.path.orEmpty()
        return "$base/$localPath#${manifest.orEmpty()}"
    }

    companion object {
        private const val DEFAULT_LIMIT = 512
        private const val NO_SIZE = -1L
        private val json = Json { ignoreUnknownKeys = true }
        val shared: AttachmentIntegrityCache = AttachmentIntegrityCache()
    }
}
