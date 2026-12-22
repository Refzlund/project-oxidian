package com.uidini.oxidian.companion.vault.install

import android.provider.DocumentsContract
import com.uidini.oxidian.companion.vault.DocumentTree
import java.io.IOException

/*
	──────────────────────────────
	   The seed on the storage
	──────────────────────────────
	`SeedBook`'s lines written to `.oxidian/setup-seed.jsonl` in the vault folder: a new line is appended (one write,
	so a crash leaves whole lines and at most one cut-off last line, which the plugin skips); a line that replaces
	another rewrites the whole file beside it (`setup-seed.jsonl-new`), which then takes its place.

	→ GOTCHA: the storage never renames over a name that is taken (DocumentTree.kt), so the old file is deleted just
	  before the new one is renamed in. A crash between the two leaves only `-new`, which `read` falls back to.
	→ KEY: callers hold one lock around a line and its file's rename (`Presync.finish`), so they go together.
	→ KEY: the file is kept OPEN for appending through the run and written a batch at a time (it was opened per line,
	  one of the download's slowest steps); `close` ends it. A rewrite closes it first and the next append reopens it.
*/

/** The seed file of one vault folder. */
internal class SeedFile(private val docs: DocumentTree, private val index: VaultIndex, header: SeedHeader) {
    /** The lines, as written. */
    var book = SeedBook(header)
        private set

    /** @description The seed an earlier run left (its `-new` copy when a rewrite was cut off), or null when there is none or it can't be read. */
    fun read(): ReadSeed? {
        val entry = index[SEED_FILE] ?: index[STAGED] ?: return null
        val text = docs.read(entry.id).use { it.readBytes() }.toString(Charsets.UTF_8)
        return parseSeed(text)
    }

    /**
     * @description Starts the file with `lines` (the ones an earlier run left that still hold), rewritten whole.
     * @throws IOException when the storage refuses
     */
    fun start(lines: List<SeedLine>) {
        book = SeedBook(book.header, lines)
        rewrite()
    }

    /**
     * @description Puts a line in (see `SeedBook.put`) and writes it.
     * @returns the lines it replaced, for `takeBack`
     * @throws IOException when the storage refuses
     */
    fun put(line: SeedLine): List<SeedLine> = putAll(listOf(line)).getValue(line)

    /**
     * @description Adds a batch of lines in one write (one rewrite instead when any replaces an earlier line).
     * @returns each line's replaced lines, for `takeBack`
     */
    fun putAll(lines: List<SeedLine>): Map<SeedLine, List<SeedLine>> {
        val replaced = lines.associateWith { book.put(it) }
        if (replaced.values.all { it.isEmpty() }) appendText(lines.joinToString("") { it.json() + "\n" }) else rewrite()
        return replaced
    }

    /** @description Appends an intent line (Batches.kt) before its files are written at their final names. */
    fun intend(begun: List<Begun>) {
        if (begun.isEmpty()) return
        book.intend(begun)
        appendText(intentJson(begun) + "\n")
    }

    /** @description Drops the intent lines once their files were vouched for or deleted (one rewrite). */
    fun clearIntents() {
        book.clearIntents()
        rewrite()
    }

    /** @description Ends the open append stream (the run is over, or the file is rewritten). */
    fun close() {
        val open = out ?: return
        out = null
        open.close()
    }

    /** @description Undoes `put` (the file it was for couldn't be renamed in). */
    fun takeBack(line: SeedLine, replaced: List<SeedLine>) {
        book.takeBack(line, replaced)
        rewrite()
    }

    /** @description Another code went into the join file: the header names it, and the file is rewritten. */
    fun rename(code: String) {
        book.rename(code)
        rewrite()
    }

    /** The seed opened for appending, while the run writes; null until the first append (or after a rewrite). */
    private var out: java.io.OutputStream? = null

    /** @description Appends whole lines in one write, flushed so a crash after it keeps them. */
    private fun appendText(text: String) {
        val stream = out ?: run {
            val entry = index[SEED_FILE] ?: throw IOException("The list of downloaded files is gone.")
            docs.write(entry.id, append = true).also { out = it }
        }
        stream.write(text.toByteArray(Charsets.UTF_8))
        stream.flush()
    }

    /** @description Writes the whole file beside the old one, then puts it in its place. */
    private fun rewrite() {
        close()
        val folder = index.folderFor(SEED_FILE)
        index[STAGED]?.let {
            docs.delete(it.id)
            index.remove(STAGED)
        }
        val staged = docs.createFile(folder, STAGED.substringAfterLast('/'))
        val stagedId = DocumentsContract.getDocumentId(staged)
        index.put(STAGED, VaultIndex.Entry(stagedId, STAGED.substringAfterLast('/'), false, 0, 0))
        docs.write(stagedId).use { it.write(book.text().toByteArray(Charsets.UTF_8)) }
        index[SEED_FILE]?.let { docs.delete(it.id) }
        index.remove(SEED_FILE)
        val (id, name) = docs.rename(stagedId, SEED_FILE.substringAfterLast('/'))
        index.remove(STAGED)
        if (name != SEED_FILE.substringAfterLast('/')) throw IOException("The storage wouldn't name the list of downloaded files.")
        index.put(SEED_FILE, VaultIndex.Entry(id, name, false, 0, 0))
    }

    private companion object {
        /** The rewrite's file beside the seed. */
        const val STAGED = "$SEED_FILE-new"
    }
}
