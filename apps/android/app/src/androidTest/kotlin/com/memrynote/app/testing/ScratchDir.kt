package com.memrynote.app.testing

import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.UUID
import org.junit.rules.ExternalResource

class ScratchDir : ExternalResource() {
    lateinit var root: File

    override fun before() {
        val cacheDir = InstrumentationRegistry.getInstrumentation().targetContext.cacheDir
        val dir = File(cacheDir, "test-${UUID.randomUUID()}")
        if (!dir.mkdirs() && !dir.isDirectory) {
            throw AssertionError("failed to create scratch directory: ${dir.path}")
        }
        root = dir
    }

    override fun after() {
        if (::root.isInitialized) {
            root.deleteRecursively()
        }
    }
}
