package com.memrynote.app.features.notes

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.core.graphics.createBitmap
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.features.notes.cover.NoteCoverUpload
import com.memrynote.app.testing.ScratchDir
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test

class NoteCoverUploadTest {
    @get:Rule val scratch = ScratchDir()

    @Test
    fun keepsPngRejectsDisguisedTextAndBoundsJpegConversion() = runBlocking {
        val resolver = InstrumentationRegistry.getInstrumentation().targetContext.contentResolver
        val staging = File(scratch.root, "stage")
        val source = File(scratch.root, "image.png")
        suspend fun prepare(file: File) = NoteCoverUpload.prepare(resolver, Uri.fromFile(file), staging, "test")
        source.writeText("not a picture")
        assertNull(prepare(source))
        assertEquals(0, staging.listFiles()?.size)
        source.outputStream().use { createBitmap(2, 2).compress(Bitmap.CompressFormat.PNG, 100, it) }
        val png = requireNotNull(prepare(source))
        assertEquals("cover-test.png", png.filename)
        assertEquals("image/png", png.mimeType)
        assertArrayEquals(source.readBytes(), png.file.readBytes())
        val unknown = File(scratch.root, "wide.bin")
        unknown.outputStream().use { createBitmap(8192, 32).compress(Bitmap.CompressFormat.PNG, 100, it) }
        val jpeg = requireNotNull(prepare(unknown))
        assertEquals("cover-test.jpg", jpeg.filename)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(jpeg.file.path, bounds)
        assertEquals("image/jpeg", bounds.outMimeType)
        assertEquals(4096, bounds.outWidth)
        assertEquals(16, bounds.outHeight)
    }
}
