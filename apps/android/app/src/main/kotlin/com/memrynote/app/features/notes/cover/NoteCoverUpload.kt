package com.memrynote.app.features.notes.cover

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.compose.runtime.Composable
import com.memrynote.app.core.Log
import com.memrynote.app.core.UserFacingError
import com.memrynote.app.design.BitmapDecoding
import java.io.File
import java.io.IOException
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext

interface NoteCoverUploader {
    val busy: StateFlow<Boolean>
    val failure: StateFlow<UserFacingError?>

    @Composable
    fun rememberPhotoLauncher(onPicked: (Uri?) -> Unit): () -> Unit

    @Composable
    fun rememberFileLauncher(onPicked: (Uri?) -> Unit): () -> Unit

    suspend fun upload(prepared: NoteCoverUpload.Prepared): String?
}

object NoteCoverUpload {
    private const val LONG_EDGE = 4096
    private const val QUALITY = 85
    private const val SUFFIX_LENGTH = 6
    private val time = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss", Locale.ROOT).withZone(ZoneOffset.UTC)

    data class Prepared(val filename: String, val mimeType: String, val file: File)

    sealed interface Plan {
        data class Keep(val extension: String) : Plan

        data object Reencode : Plan
    }

    fun plan(extension: String?): Plan = when (val ext = extension?.lowercase()) {
        "png", "jpg", "gif", "webp" -> Plan.Keep(ext)
        "jpeg" -> Plan.Keep("jpg")
        else -> Plan.Reencode
    }

    fun stamp(at: Instant = Instant.now()): String =
        time.format(at) + "-" + UUID.randomUUID().toString().take(SUFFIX_LENGTH)

    fun ref(noteId: String, filename: String): String = "attachments/$noteId/$filename"

    suspend fun prepare(
        resolver: ContentResolver,
        uri: Uri,
        stagingDir: File,
        stamp: String = stamp(),
        dispatcher: CoroutineDispatcher = Dispatchers.IO
    ): Prepared? = withContext(dispatcher) {
        stagingDir.mkdirs()
        val source = File.createTempFile("cover-", ".tmp", stagingDir)
        try {
            val stream = resolver.openInputStream(uri) ?: return@withContext null
            stream.use { input -> source.outputStream().use { input.copyTo(it) } }
            val plan = plan(extension(resolver, uri))
            val ext = (plan as? Plan.Keep)?.extension ?: "jpg"
            val output = File(stagingDir, "cover-$stamp.$ext")
            val valid = when (plan) {
                is Plan.Keep -> keep(source, output)
                Plan.Reencode -> reencode(source, output)
            }
            val mime = if (ext == "jpg") "image/jpeg" else "image/$ext"
            if (valid) Prepared(output.name, mime, output) else null
        } finally {
            if (source.exists() && !source.delete()) Log.storage.error("could not remove staged cover")
        }
    }

    private fun extension(resolver: ContentResolver, uri: Uri): String? {
        val mime = resolver.getType(uri)
        val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
        if (ext != null) return ext
        val name = if (uri.scheme == ContentResolver.SCHEME_FILE) {
            uri.lastPathSegment
        } else {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else null
            }
        }
        return name?.substringAfterLast('.', "")
    }

    private fun keep(source: File, output: File): Boolean {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(source.path, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return false
        if (!source.renameTo(output)) throw IOException()
        return true
    }

    private suspend fun reencode(source: File, output: File): Boolean {
        val bitmap = BitmapDecoding.decodeFile(source, LONG_EDGE, LONG_EDGE) ?: return false
        var written = false
        try {
            written = output.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, QUALITY, it) }
            return written
        } finally {
            bitmap.recycle()
            if (!written && output.exists() && !output.delete()) Log.storage.error("could not remove partial cover")
        }
    }
}
