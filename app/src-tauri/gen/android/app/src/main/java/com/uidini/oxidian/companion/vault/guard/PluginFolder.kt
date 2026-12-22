package com.uidini.oxidian.companion.vault.guard

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import com.uidini.oxidian.companion.vault.DocumentTree
import com.uidini.oxidian.companion.vault.install.PLUGIN_LIST
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream

/*
	──────────────────────────────
	   Oxidian's files in a vault folder
	──────────────────────────────
	Looking at Oxidian's files, reading them for a copy, and putting them back. The storage is behind `VaultStorage`, so
	`FolderGuardTest` runs the whole of it on real folders.

	→ KEY: everything is found by listing folders from the vault down, never by a path built into a document id.
	→ KEY: only `CODE_FILES` and the plugin list are ever written here.
	→ KEY: Oxidian is where Obsidian finds it: Obsidian reads the manifest of EVERY folder in `plugins/` and goes by its id;
	  only of two with one id does the folder named after the id win (app.js `loadManifests`, 1.15.1). So an Oxidian
	  unpacked into `oxidian-main` is Oxidian, and is never given a second one beside it.
	→ GOTCHA: files are written in place (`wt`), as Android's storage never replaces a name (DocumentTree.kt). That is
	  safe here because the manifest goes last and a file cut short is still broken at the next look.
*/

/** What this needs of the storage a vault is on. Ids are the storage's own. */
interface VaultStorage {
    /** @description What is directly in a folder. */
    fun children(folderId: String): List<Item>

    fun read(fileId: String): InputStream

    /** @description Opens a file for writing it anew from its start. */
    fun write(fileId: String): OutputStream

    /**
     * @description Makes an empty file or a folder under exactly this name.
     * @returns its id
     * @throws IOException when the storage refuses, or names it otherwise
     */
    fun make(parentId: String, name: String, folder: Boolean): String

    /** One thing in a folder. */
    data class Item(
        val id: String,
        val name: String,
        val isFolder: Boolean,
        val size: Long,
        /** ms since epoch; 0 when the storage doesn't say. */
        val modified: Long,
    )
}

/** A vault folder reached through Android's Storage Access Framework. */
internal class SafStorage(context: Context, tree: Uri) : VaultStorage {
    private val docs = DocumentTree(context.contentResolver, tree)

    override fun children(folderId: String) = docs.children(folderId).map { VaultStorage.Item(it.id, it.name, it.isFolder, it.size, it.modified) }

    override fun read(fileId: String) = docs.read(fileId)

    override fun write(fileId: String) = docs.write(fileId)

    override fun make(parentId: String, name: String, folder: Boolean): String {
        val id = if (folder) docs.createFolder(parentId, name) else DocumentsContract.getDocumentId(docs.createFile(parentId, name))
        if (docs.displayName(id) != name) {
            // The name was taken meanwhile and the storage chose another, which Obsidian would never read.
            docs.delete(id)
            throw IOException("The storage wouldn’t name $name as asked.")
        }
        return id
    }
}

/** The old text of a plugin list being written, kept in the app until the new one is seen whole, by the folder's key. */
interface ListJournal {
    /** @description The old text of a write that didn't finish; null when there is none. */
    fun old(key: String): String?

    fun keep(key: String, text: String)

    fun done(key: String)
}

/** Obsidian's folder in a vault, and the plugins' folder in that. */
private const val CONFIG = ".obsidian"
private const val PLUGINS = "plugins"

/** The plugin list's name in `.obsidian`. */
private val LIST_NAME = PLUGIN_LIST.substringAfterLast('/')

/** The most bytes read of a file that is a few KB (a manifest, the plugin list). */
private const val MAX_SMALL = 256 * 1024

/** One vault folder's Oxidian. */
class PluginFolder(
    private val storage: VaultStorage,
    /** The vault folder's id. */
    private val root: String,
) {
    /**
     * @description Looks at Oxidian here, in the folder Obsidian runs it from (see the file note). Cheap while it is whole
     * in its usual folder: four listings, its files read only when a size or time changed. Otherwise the other plugins'
     * manifests are read too; main.js never again while it is unchanged.
     * @param last - the look before, whose verdict stands while nothing changed
     * @returns null when the folder has no `.obsidian` (not a vault Obsidian opened, or one with its settings elsewhere):
     *   nothing can be said of it
     * @throws IOException or SecurityException when the folder can't be read
     */
    fun look(last: Look? = null): Look? {
        val config = storage.children(root).let { named(it, CONFIG, folder = true) } ?: return null
        val inConfig = storage.children(config.id)
        val list = named(inConfig, LIST_NAME, folder = false)
        val plugins = named(inConfig, PLUGINS, folder = true)?.let { storage.children(it.id) }.orEmpty().filter { it.isFolder }

        val usualFolder = named(plugins, OXIDIAN_ID, folder = true)
        val usual = usualFolder?.let { codeIn(it.id) }.orEmpty()
        val here = judged(OXIDIAN_ID, usual, list, last)
        if (here.problem == null || usual[MANIFEST_FILE]?.let(::manifestOf) != null) return here

        // Obsidian finds no Oxidian in its usual folder. Of several others it runs whichever its storage lists first, which
        // isn't known here: a whole one counts then, as in doubt Oxidian is there. The one of last time is tried first.
        val others = plugins.filter { it != usualFolder }.sortedByDescending { it.name == last?.folder }.asSequence()
            .map { it.name to codeIn(it.id) }
            .filter { (_, files) -> files[MANIFEST_FILE]?.let(::manifestOf) != null }
            .map { (name, files) -> judged(name, files, list, last) }
        var broken: Look? = null
        for (other in others) {
            if (other.problem == null) return other
            broken = broken ?: other
        }
        return broken ?: here
    }

    /**
     * @description What one plugin folder's code files say.
     * @param name - the folder's name
     * @param items - its code files
     * @param list - the vault's plugin list, or null
     * @param last - the look before, whose verdict stands while nothing changed
     */
    private fun judged(name: String, items: Map<String, VaultStorage.Item>, list: VaultStorage.Item?, last: Look?): Look {
        val files = CODE_FILES.joinToString("|") { stamp(it, items[it]) }
        val listStamp = stamp(LIST_NAME, list)
        // A storage that doesn't say when files changed is read every time: nothing else would tell.
        val timed = (items.values + list).all { it == null || it.modified != 0L }
        if (timed && last != null && last.folder == name && last.files == files && last.list == listStamp) return last

        val manifest = items[MANIFEST_FILE]?.let(::manifestOf)
        val main = items[MAIN_FILE]?.takeIf { manifest != null }?.let { storage.read(it.id).use(::readMain) }
        val problem = when {
            items[MANIFEST_FILE] == null -> "manifest.json is gone"
            items[MAIN_FILE] == null -> "main.js is gone"
            main == null -> "manifest.json can't be read"
            else -> main.problem
        }
        return Look(files, listStamp, problem, manifest?.version?.takeIf { problem == null }, listedIn(list?.let(::small)), main?.fixed == true, name)
    }

    /**
     * @description Copies Oxidian's files out into a folder of the app's.
     * @param from - the plugin folder they are in (`Look.folder`)
     * @returns the names copied
     */
    fun copyTo(dir: File, from: String): List<String> = codeFiles(from).map { (name, item) ->
        storage.read(item.id).use { input -> File(dir, name).outputStream().use(input::copyTo) }
        name
    }

    /**
     * @description Writes Oxidian's files here in `CODE_FILES`' order (the manifest last), making its folder where it is
     * gone.
     * @param files - the files by name; one that isn't Oxidian's code is never written
     * @param into - the plugin folder they go into (`Look.folder`)
     * @throws IOException or SecurityException when the folder can't be written: what is left is still broken
     */
    fun putBack(files: Map<String, File>, into: String) {
        var folder = root
        for (name in listOf(CONFIG, PLUGINS, into)) folder = child(folder, name, folder = true)?.id ?: storage.make(folder, name, folder = true)
        for (name in CODE_FILES) {
            val file = files[name] ?: continue
            val id = child(folder, name, folder = false)?.id ?: storage.make(folder, name, folder = false)
            storage.write(id).use { output -> file.inputStream().use { it.copyTo(output) } }
        }
    }

    /**
     * @description Switches Oxidian on in the vault's plugin list, keeping every other entry. The old text is kept in the
     * app first, and put back when the new one can't be written whole: a damaged list switches every plugin off.
     * @param key - the folder's key, for `lists`
     * @returns false when the list can't be read as one: it is left as it is
     * @throws IOException or SecurityException when it can't be written: it holds the old text again, or will after the
     *   next check (`mendList`)
     */
    fun switchOn(lists: ListJournal, key: String): Boolean {
        val config = child(root, CONFIG, folder = true) ?: throw IOException("The vault has no .obsidian folder.")
        val list = child(config.id, LIST_NAME, folder = false)
        val old = list?.let(::small)
        return when (val edit = switchedOn(old)) {
            ListEdit.Unchanged -> true
            ListEdit.Unreadable -> false
            is ListEdit.Write -> {
                val id = list?.id ?: storage.make(config.id, LIST_NAME, folder = false)
                lists.keep(key, old.orEmpty())
                try {
                    writeText(id, edit.text)
                } catch (e: Exception) {
                    // PROPAGATE, with the old text back first; when that fails too it stays kept, and the next check does it.
                    try {
                        writeText(id, old.orEmpty())
                        lists.done(key)
                    } catch (again: Exception) {
                        e.addSuppressed(again)
                    }
                    throw e
                }
                lists.done(key)
                true
            }
        }
    }

    /**
     * @description Puts the plugin list's old text back when an earlier `switchOn` was cut short (the app was killed, or the
     * storage refused) and left it damaged. One that can be read as a list again is somebody's newer one, and stays.
     * @throws IOException or SecurityException when it can't be written now: the next check tries again
     */
    fun mendList(lists: ListJournal, key: String) {
        val old = lists.old(key) ?: return
        val list = child(root, CONFIG, folder = true)?.let { child(it.id, LIST_NAME, folder = false) }
        if (list != null) {
            val now = small(list)
            if (now.isBlank() || listedIn(now) == Listed.UNREADABLE) writeText(list.id, old)
        }
        lists.done(key)
    }

    /** @description Writes a small file and reads it back. @throws IOException when it doesn't hold the text */
    private fun writeText(id: String, text: String) {
        storage.write(id).use { it.write(text.toByteArray(Charsets.UTF_8)) }
        val written = storage.read(id).use { String(it.readBytes(), Charsets.UTF_8) }
        if (written != text) throw IOException("The plugin list wasn't written whole.")
    }

    /** @description A plugin folder's code files, by name; empty when the folder is gone. */
    private fun codeFiles(plugin: String): Map<String, VaultStorage.Item> {
        var folder = root
        for (name in listOf(CONFIG, PLUGINS, plugin)) folder = child(folder, name, folder = true)?.id ?: return emptyMap()
        return codeIn(folder)
    }

    /** @description Oxidian's manifest in a file; null when it isn't one. */
    private fun manifestOf(item: VaultStorage.Item): Manifest? = parseManifest(small(item))

    /** @description The code files directly in a folder, by name. */
    private fun codeIn(folderId: String): Map<String, VaultStorage.Item> {
        val items = storage.children(folderId)
        return CODE_FILES.mapNotNull { name -> named(items, name, folder = false)?.let { name to it } }.toMap()
    }

    /** @description The file or folder of a name in a folder, or null. */
    private fun child(parentId: String, name: String, folder: Boolean): VaultStorage.Item? = named(storage.children(parentId), name, folder)

    /** @description The item of a name, ignoring case as Android's storage does. */
    private fun named(items: List<VaultStorage.Item>, name: String, folder: Boolean): VaultStorage.Item? =
        items.firstOrNull { it.isFolder == folder && it.name.equals(name, ignoreCase = true) }

    /** @description A file's size and time as text; `-` for one that isn't there. */
    private fun stamp(name: String, item: VaultStorage.Item?): String = if (item == null) "$name:-" else "$name:${item.size}:${item.modified}"

    /** @description A small file's text; one far bigger than it can be reads as `?`, which is neither a manifest nor a list. */
    private fun small(item: VaultStorage.Item): String {
        if (item.size > MAX_SMALL) return "?"
        return storage.read(item.id).use { String(it.readBytes(), Charsets.UTF_8) }
    }
}
