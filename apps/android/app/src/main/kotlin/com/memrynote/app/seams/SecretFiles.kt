package com.memrynote.app.seams

import android.util.AtomicFile
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

interface SecretFiles {
    fun read(account: String): ByteArray?

    fun write(account: String, bytes: ByteArray)

    fun delete(account: String)
}

class AtomicSecretFiles(private val directory: File) : SecretFiles {
    override fun read(account: String): ByteArray? {
        val file = fileFor(account)
        if (!file.exists()) return null
        return AtomicFile(file).readFully()
    }

    override fun write(account: String, bytes: ByteArray) {
        if (!directory.exists() && !directory.mkdirs() && !directory.isDirectory) {
            throw IOException("could not create secure store directory")
        }
        val atomicFile = AtomicFile(fileFor(account))
        val stream: FileOutputStream = atomicFile.startWrite()
        var committed = false
        try {
            stream.write(bytes)
            atomicFile.finishWrite(stream)
            if (!bytes.contentEquals(atomicFile.readFully())) throw IOException("secret commit failed")
            committed = true
        } finally {
            if (!committed) {
                atomicFile.failWrite(stream)
            }
        }
    }

    override fun delete(account: String) {
        val file = fileFor(account)
        val backup = File("${file.path}.bak")
        if (!file.exists() && !backup.exists()) return
        AtomicFile(file).delete()
        if (file.exists() || backup.exists()) {
            throw IOException("could not delete secret file")
        }
    }

    fun fileFor(account: String): File = File(directory, "$account.bin")
}
