package com.memrynote.app.features.tasks

import android.database.sqlite.SQLiteDatabase
import com.memrynote.app.testing.ScratchVault
import com.memrynote.core.Vault
import java.io.File

internal fun ScratchVault.seedDesktopTaskField() {
    // Only desktop authors schemas. Seed the two tables before Rust migrates the fixture:
    // API 31's system SQLite cannot compile the migrated JSON1 indexes and triggers.
    vault.close()
    val source = File(directory, "data.db")
    val seeded = File(directory, "desktop").apply { mkdir() }
    SQLiteDatabase.openOrCreateDatabase(File(seeded, "data.db"), null).use { db ->
        SQLiteDatabase.openDatabase(source.path, null, SQLiteDatabase.OPEN_READONLY).use { schema ->
            val tables = "SELECT sql FROM sqlite_master WHERE type='table' " +
                "AND name IN ('sync_items','tag_definitions')"
            schema.rawQuery(tables, null).use { rows ->
                while (rows.moveToNext()) db.execSQL(rows.getString(0))
            }
        }
        db.execSQL("INSERT INTO tag_definitions(name,color) VALUES('keep','#3b82f6')")
        db.execSQL(
            """INSERT INTO sync_items(item_type,item_id,payload,payload_state,updated_at)
               VALUES('tag_definition','keep',?,'full',1)""",
            arrayOf("""{"name":"keep","schema":{"t":1,"fields":[{"name":"Office"}]}}""")
        )
    }
    vault = Vault.open(ScratchVault.VAULT_ID, seeded.path)
}
