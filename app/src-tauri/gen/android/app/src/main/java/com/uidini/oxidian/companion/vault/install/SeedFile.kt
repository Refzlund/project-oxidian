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
    fun put(line: SeedLine): List<SeedLine> {
        val replaced = book.put(line)
        if (replaced.isEmpty()) append(line) else rewrite()
        return replaced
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

    /** @description Appends one line, in one write. */
    private fun append(line: SeedLine) {
        val entry = index[SEED_FILE] ?: throw IOException("The list of downloaded files is gone.")
        docs.write(entry.id, append = true).use { it.write((line.json() + "\n").toByteArray(Charsets.UTF_8)) }
    }

    /** @description Writes the whole file beside the old one, then puts it in its place. */
    private fun rewrite() {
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
