package com.uidini.oxidian.companion.vault.guard

import com.uidini.oxidian.companion.core.CompanionException
import com.uidini.oxidian.companion.core.plain
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.io.OutputStream

/** A vault folder on this computer's disk, which writes down every file opened for writing. */
private class DiskStorage : VaultStorage {
    /** The names written, in order. */
    val written = mutableListOf<String>()

    /** Refuses writing this name (the storage is full, the process is killed). */
    var refuse: String? = null

    override fun children(folderId: String) =
        File(folderId).listFiles().orEmpty().map { VaultStorage.Item(it.path, it.name, it.isDirectory, it.length(), it.lastModified()) }

    /** Called with each file read, before it is. */
    var onRead: (String) -> Unit = {}

    override fun read(fileId: String) = File(fileId).also { onRead(fileId) }.inputStream()

    override fun write(fileId: String): OutputStream {
        val file = File(fileId)
        if (file.name == refuse) throw IOException("no room")
        written += file.name
        val out = file.outputStream()
        val room = (if (stayFull) roomFor[file.name] else roomFor.remove(file.name)) ?: return out
        // The storage fills up in the middle of the file, or (`quietly`) keeps only a part of it without a word.
        return object : OutputStream() {
            override fun write(b: Int) = write(byteArrayOf(b.toByte()))
            override fun write(b: ByteArray, off: Int, len: Int) {
                out.write(b, off, minOf(len, room))
                if (!quietly && len > room) throw IOException("no room")
            }
            override fun close() = out.close()
        }
    }

    /** The next write of a name keeps this many bytes. */
    val roomFor = mutableMapOf<String, Int>()
    var quietly = false

    /** Every write of it does, not only the next. */
    var stayFull = false

    override fun make(parentId: String, name: String, folder: Boolean): String {
        val made = File(parentId, name)
        if (folder) made.mkdir() else made.createNewFile()
        return made.path
    }
}

/** The whole of looking after a folder, on real files: the owner's broken vault first. */
class FolderGuardTest {
    @get:Rule
    val temp = TemporaryFolder()

    private val storage = DiskStorage()
    private var now = 1_800_000_000_000L
    private var index: JSONObject? = null
    private var downloads = 0
    private var download: () -> Map<String, File> = { release("0.7.0") }

    private lateinit var vault: File
    private lateinit var plugin: File
    private lateinit var list: File
    private lateinit var copy: KeptCopy
    private lateinit var guard: FolderGuard

    @Before
    fun setUp() {
        vault = temp.newFolder("Vault")
        plugin = File(vault, ".obsidian/plugins/project-oxidian").apply { mkdirs() }
        list = File(vault, ".obsidian/community-plugins.json").apply { writeText("""["obsidian42-brat", "omnisearch", "project-oxidian"]""") }
        copy = KeptCopy(temp.newFolder("copies"), { index }, { index = it })
        guard = FolderGuard(copy, releases, lists, { now }, { _, _ -> }, oldest = "0.7.0")
    }

    /** The newest release: its version, asked for first, then its files. */
    private var newest = "0.7.0"
    private val releases = object : ReleaseSource {
        override fun newest() = PluginRelease(newest, emptyList())

        override fun fetch(release: PluginRelease, asked: Boolean): Map<String, File> {
            downloads++
            return download()
        }
    }

    private val oldLists = mutableMapOf<String, String>()
    private val lists = object : ListJournal {
        override fun old(key: String) = oldLists[key]

        override fun keep(key: String, text: String) {
            oldLists[key] = text
        }

        override fun done(key: String) {
            oldLists.remove(key)
        }
    }

    private fun ask(record: FolderRecord? = null) = guard.repairAsked(folder(), "vault", record)

    private fun mainOf(version: String) = "/* $version */\n" + "var a=1;".repeat(20_000) + "b=`own-code-written`;module.exports=a;"

    /** A main.js from before the fix that keeps Oxidian from losing its own files. */
    private fun oldMainOf(version: String) = mainOf(version).replace("own-code-written", "")

    private fun manifestOf(version: String) = """{"id":"project-oxidian","version":"$version","oxidianProtocol":1}"""

    /** Writes one Oxidian's code into a folder. */
    private fun code(dir: File, version: String) {
        File(dir, "main.js").writeText(mainOf(version))
        File(dir, "styles.css").writeText("/* $version */")
        File(dir, "manifest.json").writeText(manifestOf(version))
    }

    private fun release(version: String): Map<String, File> {
        val dir = temp.newFolder()
        code(dir, version)
        return CODE_FILES.associateWith { File(dir, it) }
    }

    /**
     * The owner's vault as it was found (2026-12-21): Oxidian's own sync had renamed main.js and manifest.json to
     * conflict copies, and a set it never put in place waited in `.oxidian/staging`.
     */
    private fun ownersVault() {
        File(plugin, "styles.css").writeText("/* 0.6.3 */")
        File(plugin, "data.json").writeText("""{"theme":"mine"}""")
        File(plugin, "currency-rates.json").writeText("{}")
        File(plugin, "main (conflict Arthur 2026-12-20 1506).js").writeText(mainOf("0.6.3"))
        File(plugin, "manifest (conflict Arthur 2026-12-20 1506).json").writeText(manifestOf("0.6.3"))
        code(File(vault, ".oxidian/staging/.obsidian/plugins/project-oxidian").apply { mkdirs() }, "0.3.1")
    }

    private fun folder() = PluginFolder(storage, vault.path)

    private fun check(before: FolderRecord?, writable: Boolean = true) = guard.check(folder(), "vault", before, writable, inFront = false)

    /** @description Two looks, two minutes apart. */
    private fun checkTwice(writable: Boolean = true): Checked {
        val first = check(null, writable)
        assertTrue(first.again)
        now += SETTLE_MS
        return check(first.record, writable)
    }

    /** @description Every file below the vault that isn't Oxidian's code in its place, by path, with its text. */
    private fun others() = vault.walk().filter { it.isFile && !(it.parentFile == plugin && it.name in CODE_FILES) }.associate { it.relativeTo(vault).path to it.readText() }

    @Test
    fun `the owner's vault is broken, not uninstalled, and is repaired from the release`() {
        ownersVault()
        val before = others()
        val look = folder().look()!!
        assertEquals("manifest.json is gone", look.problem)
        assertEquals(Listed.YES, look.listed)

        val done = checkTwice()

        assertTrue(done.repaired)
        assertNull(done.record!!.look.problem)
        assertEquals("0.7.0", done.record!!.look.version)
        assertEquals(mainOf("0.7.0"), File(plugin, "main.js").readText())
        assertEquals("/* 0.7.0 */", File(plugin, "styles.css").readText())
        // The manifest last, and nothing else written: the settings, the conflict copies and the staged set stay.
        assertEquals(listOf("main.js", "styles.css", "manifest.json"), storage.written)
        assertEquals(before, others())
    }

    @Test
    fun `the owner's vault without permission to write asks, and the person's repair works`() {
        ownersVault()
        val asked = checkTwice(writable = false)
        assertFalse(asked.repaired)
        assertTrue(asked.record!!.help)
        assertEquals(0, downloads)
        assertEquals(emptyList<String>(), storage.written)

        val (outcome, record) = ask(asked.record)
        assertEquals(Asked.REPAIRED, outcome)
        assertEquals("0.7.0", record!!.look.version)
        assertFalse(record.help)
        assertEquals(listOf("main.js", "styles.css", "manifest.json"), storage.written)
    }

    @Test
    fun `an uninstalled Oxidian stays away until the person asks for it`() {
        plugin.deleteRecursively()
        list.writeText("""["obsidian42-brat", "omnisearch"]""")
        val first = checkTwice()
        assertTrue(first.record!!.help)
        now += 30L * 24 * 60 * 60_000
        assertFalse(check(first.record).repaired)
        assertEquals(0, downloads)
        assertFalse(plugin.exists())
        assertEquals(emptyList<String>(), storage.written)

        assertEquals(Asked.REPAIRED, ask(first.record).first)
        assertEquals(listOf("obsidian42-brat", "omnisearch", "project-oxidian"), plain(JSONArray(list.readText())))
        assertEquals("0.7.0", folder().look()!!.version)
    }

    @Test
    fun `an Oxidian uninstalled while its files were fetched is not put back`() {
        ownersVault()
        download = { list.writeText("""["obsidian42-brat"]"""); release("0.7.0") }
        val done = checkTwice()
        assertEquals(1, downloads)
        assertFalse(done.repaired)
        assertEquals(emptyList<String>(), storage.written)
        assertFalse(File(plugin, "main.js").exists())
    }

    @Test
    fun `an update that finished while files were fetched is not written over`() {
        ownersVault()
        download = { code(plugin, "0.8.0"); release("0.7.0") }
        assertFalse(checkTwice().repaired)
        assertEquals("0.8.0", folder().look()!!.version)
        assertEquals(emptyList<String>(), storage.written)
    }

    @Test
    fun `a repair cut short leaves no manifest, and the next one finishes it`() {
        plugin.deleteRecursively()
        storage.refuse = "styles.css"
        val cut = checkTwice()
        assertFalse(cut.repaired)
        assertTrue(cut.record!!.help)
        assertFalse(File(plugin, "manifest.json").exists())

        storage.refuse = null
        // Another file landed, so the two looks start again; and not within the hour.
        val again = check(cut.record)
        now += SETTLE_MS
        assertFalse(check(again.record).repaired)
        now += RETRY_MS
        assertTrue(check(again.record).repaired)
    }

    @Test
    fun `a whole Oxidian is copied after two looks, and put back from there without the network`() {
        code(plugin, "0.7.0")
        val kept = checkTwice()
        assertEquals("0.7.0", copy.version)
        assertEquals(kept.record!!.look.files, kept.record!!.copied)

        File(plugin, "manifest.json").delete()
        File(plugin, "main.js").writeText(mainOf("0.8.0").take(120_003))
        val seen = check(kept.record)
        assertFalse(seen.repaired)
        now += SETTLE_MS
        assertTrue(check(seen.record).repaired)
        assertEquals(mainOf("0.7.0"), File(plugin, "main.js").readText())
        assertEquals(0, downloads)
    }

    @Test
    fun `a half-finished update is neither copied nor repaired between two looks`() {
        code(plugin, "0.7.0")
        val kept = checkTwice().record
        File(plugin, "main.js").writeText(mainOf("0.8.0").take(120_003))
        val half = check(kept)
        assertTrue(half.again)
        now += SETTLE_MS
        // The update went on meanwhile.
        code(plugin, "0.8.0")
        val fresh = check(half.record)
        assertTrue(fresh.again)
        assertEquals("0.7.0", copy.version)
        now += SETTLE_MS
        check(fresh.record)
        assertEquals("0.8.0", copy.version)
        assertEquals(1, File(temp.root, "copies").listFiles()!!.size)
    }

    @Test
    fun `an update that begins while the copy is made keeps the copy before`() {
        code(plugin, "0.7.0")
        val kept = checkTwice().record
        code(plugin, "0.8.0")
        val seen = check(kept)
        now += SETTLE_MS
        storage.onRead = { if (it.endsWith("main.js")) File(plugin, "styles.css").writeText("/* 0.9.0, begun */") }
        assertEquals(kept!!.copied, check(seen.record).record!!.copied)
        assertEquals("0.7.0", copy.version)
        assertEquals(mainOf("0.7.0"), copy.intact()!!.getValue("main.js").readText())
    }

    @Test
    fun `a copy that can't be finished leaves nothing behind, however often it is tried`() {
        code(plugin, "0.7.0")
        val copies = File(temp.root, "copies")
        File(copies, "copy-killed").mkdirs()
        var record = check(null).record
        now += SETTLE_MS
        storage.onRead = { if (it.endsWith("styles.css")) throw IOException("no room") }
        repeat(3) {
            record = check(record).record
            assertEquals(emptyList<File>(), copies.listFiles()!!.toList())
        }
        storage.onRead = {}
        assertEquals(record!!.look.files, check(record).record!!.copied)
        assertEquals("0.7.0", copy.version)
    }

    @Test
    fun `a copy that fails keeps the one before`() {
        code(plugin, "0.7.0")
        val kept = checkTwice().record
        code(plugin, "0.8.0")
        val seen = check(kept)
        now += SETTLE_MS
        storage.onRead = { if (it.endsWith("styles.css")) throw IOException("no room") }
        check(seen.record)
        assertEquals(mainOf("0.7.0"), copy.intact()!!.getValue("main.js").readText())
        assertEquals(1, File(temp.root, "copies").listFiles()!!.size)
    }

    @Test
    fun `the plugin list keeps its old text when the new one can't be written`() {
        code(plugin, "0.7.0")
        val before = """["obsidian42-brat", "omnisearch"]"""
        for (quiet in listOf(false, true)) {
            list.writeText(before)
            storage.quietly = quiet
            storage.roomFor["community-plugins.json"] = 12
            assertThrows(IOException::class.java) { ask() }
            assertEquals(before, list.readText())
            assertEquals(emptyMap<String, String>(), oldLists)
        }
        // The next try goes through.
        assertEquals(Asked.REPAIRED, ask().first)
        assertEquals(listOf("obsidian42-brat", "omnisearch", "project-oxidian"), plain(JSONArray(list.readText())))
    }

    @Test
    fun `a plugin list that can't even get its old text back at once gets it at the next check`() {
        code(plugin, "0.7.0")
        val before = """["obsidian42-brat", "omnisearch"]"""
        list.writeText(before)
        storage.roomFor["community-plugins.json"] = 12
        storage.stayFull = true
        assertThrows(IOException::class.java) { ask() }
        assertEquals(before.take(12), list.readText())
        // Still no room: kept for later.
        val seen = check(null)
        assertEquals(Listed.UNREADABLE, seen.record!!.look.listed)
        storage.roomFor.clear()
        assertEquals(Listed.NO, check(seen.record).record!!.look.listed)
        assertEquals(before, list.readText())
    }

    @Test
    fun `a plugin list left damaged gets its old text back at the next check`() {
        code(plugin, "0.7.0")
        val before = """["obsidian42-brat", "omnisearch"]"""
        for (damaged in listOf("", """["obsidian42-""")) {
            // Killed while writing, or the old text couldn't be put back at once.
            list.writeText(damaged)
            oldLists["vault"] = before
            // A folder the app may only read is left for later.
            check(null, writable = false)
            assertEquals(damaged, list.readText())
            assertEquals(Listed.NO, check(null).record!!.look.listed)
            assertEquals(before, list.readText())
            assertEquals(emptyMap<String, String>(), oldLists)
        }
        // Written by Obsidian since: that one stays.
        list.writeText("""["tray"]""")
        oldLists["vault"] = before
        check(null)
        assertEquals("""["tray"]""", list.readText())
        assertEquals(emptyMap<String, String>(), oldLists)
    }

    @Test
    fun `a release too old is not put back, the card says so, and the next one is`() {
        ownersVault()
        newest = "0.6.3"
        val waiting = checkTwice()
        assertFalse(waiting.repaired)
        assertTrue(waiting.record!!.help)
        assertEquals("0.6.3", waiting.record!!.tooOld)

        val (asked, record) = ask(waiting.record!!.copy(hidden = true))
        assertEquals(Asked.WAITING, asked)
        assertEquals("0.6.3", record!!.tooOld)
        assertFalse(record.hidden)
        assertEquals(0, downloads)
        assertEquals(emptyList<String>(), storage.written)

        // Another failure is another reason.
        now += RETRY_MS
        newest = "0.7.0"
        download = { throw CompanionException("offline", "no network") }
        val offline = check(record).record
        assertNull(offline!!.tooOld)
        download = { release("0.7.0") }
        now += RETRY_MS
        assertTrue(check(offline).repaired)
    }

    @Test
    fun `an Oxidian too old is neither kept nor put back from a copy`() {
        code(plugin, "0.6.3")
        val seen = checkTwice().record
        assertNull(copy.version)
        assertEquals(seen!!.look.files, seen.copied)

        // A copy an app with a lower limit kept.
        assertTrue(copy.keep(folder(), folder().look()!!, "vault"))
        plugin.deleteRecursively()
        val gone = check(seen)
        now += SETTLE_MS
        assertTrue(check(gone.record).repaired)
        assertEquals(1, downloads)
        assertEquals("0.7.0", folder().look()!!.version)
    }

    @Test
    fun `old code under a fixed manifest is left running, and never kept`() {
        code(plugin, "0.7.0")
        val kept = checkTwice().record
        File(plugin, "main.js").writeText(oldMainOf("0.6.3"))
        File(plugin, "manifest.json").writeText(manifestOf("0.8.0"))
        val seen = check(kept)
        now += SETTLE_MS
        val after = check(seen.record)
        // It loads, so it is no alarm: sync may be about to bring the rest.
        assertNull(after.record!!.look.problem)
        assertFalse(after.record!!.help)
        assertFalse(after.repaired)
        assertEquals(Asked.FINE, ask(after.record).first)
        assertEquals(emptyList<String>(), storage.written)
        assertEquals("0.7.0", copy.version)
        assertEquals(mainOf("0.7.0"), copy.intact()!!.getValue("main.js").readText())
    }

    @Test
    fun `a copy without the fix is not put back`() {
        code(plugin, "0.7.0")
        File(plugin, "main.js").writeText(oldMainOf("0.7.0"))
        // Kept by an app that went by the manifest alone.
        assertTrue(copy.keep(folder(), folder().look()!!, "vault"))
        plugin.deleteRecursively()
        assertTrue(checkTwice().repaired)
        assertEquals(1, downloads)
        assertEquals(mainOf("0.7.0"), File(plugin, "main.js").readText())
    }

    @Test
    fun `a release without the fix is not put back, whatever its number, and is fetched once`() {
        ownersVault()
        download = { release("0.7.0").also { it.getValue("main.js").writeText(oldMainOf("0.7.0")) } }
        val waiting = checkTwice()
        assertFalse(waiting.repaired)
        assertEquals("0.7.0", waiting.record!!.tooOld)
        now += RETRY_MS
        val still = check(waiting.record)
        assertEquals("0.7.0", still.record!!.tooOld)
        assertEquals(1, downloads)
        // The person may ask again: it could have been published anew.
        assertEquals(Asked.WAITING, ask(still.record).first)
        assertEquals(2, downloads)
        assertEquals(emptyList<String>(), storage.written)

        newest = "0.7.1"
        download = { release("0.7.1") }
        now += RETRY_MS
        assertTrue(check(still.record).repaired)
    }

    @Test
    fun `an Oxidian in a folder with another name is Oxidian`() {
        // Its usual folder holds only leftovers.
        ownersVault()
        val other = File(vault, ".obsidian/plugins/oxidian-main").apply { mkdirs() }
        code(other, "0.7.0")
        val seen = checkTwice().record
        assertNull(seen!!.look.problem)
        assertFalse(seen.help)
        assertEquals(Asked.FINE, ask(seen).first)
        assertEquals(0, downloads)
        assertEquals(emptyList<String>(), storage.written)
        // Its copy is that folder's.
        assertEquals(mainOf("0.7.0"), copy.intact()!!.getValue("main.js").readText())
    }

    @Test
    fun `an Oxidian in a folder with another name is repaired there`() {
        plugin.deleteRecursively()
        val other = File(vault, ".obsidian/plugins/oxidian-main").apply { mkdirs() }
        code(other, "0.7.0")
        File(other, "main.js").delete()
        val done = checkTwice()
        assertTrue(done.repaired)
        assertNull(done.record!!.look.problem)
        assertEquals(mainOf("0.7.0"), File(other, "main.js").readText())
        assertFalse(plugin.exists())

        // When the person asks, too.
        File(other, "main.js").delete()
        assertEquals(Asked.REPAIRED, ask(done.record).first)
        assertEquals(mainOf("0.7.0"), File(other, "main.js").readText())
        assertFalse(plugin.exists())
    }

    @Test
    fun `the usual folder is the one Obsidian runs when both hold a manifest`() {
        code(plugin, "0.7.0")
        File(plugin, "main.js").delete()
        val other = File(vault, ".obsidian/plugins/a-copy").apply { mkdirs() }
        code(other, "0.6.3")
        val done = checkTwice()
        assertTrue(done.repaired)
        assertEquals(mainOf("0.7.0"), File(plugin, "main.js").readText())
        assertEquals(mainOf("0.6.3"), File(other, "main.js").readText())
    }

    @Test
    fun `a whole Oxidian among several counts, and other plugins don't`() {
        plugin.deleteRecursively()
        for (name in listOf("a", "b", "c")) code(File(vault, ".obsidian/plugins/$name").apply { mkdirs() }, "0.7.0")
        File(vault, ".obsidian/plugins/a/main.js").delete()
        File(vault, ".obsidian/plugins/b/main.js").delete()
        assertNull(folder().look()!!.problem)

        File(vault, ".obsidian/plugins/c/manifest.json").writeText("""{"id":"another","version":"1.0.0"}""")
        assertEquals("main.js is gone", folder().look()!!.problem)
        for (name in listOf("a", "b")) File(vault, ".obsidian/plugins/$name/manifest.json").delete()
        assertEquals("manifest.json is gone", folder().look()!!.problem)
    }

    @Test
    fun `another plugin's folder is never taken for Oxidian's`() {
        plugin.deleteRecursively()
        val calendar = File(vault, ".obsidian/plugins/calendar").apply { mkdirs() }
        File(calendar, "main.js").writeText("module.exports=calendar;")
        File(calendar, "manifest.json").writeText("""{"id":"calendar","version":"1.0.0"}""")
        File(vault, ".obsidian/plugins/half-gone").mkdirs()
        val before = others()
        assertTrue(checkTwice().repaired)
        assertEquals("0.7.0", folder().look()!!.version)
        assertEquals(OXIDIAN_ID, folder().look()!!.folder)
        assertEquals(before, others())
    }

    @Test
    fun `an unchanged main js is read once, wherever it is and whatever is wrong`() {
        var reads = 0
        storage.onRead = { if (it.endsWith("main.js")) reads++ }
        code(plugin, "0.7.0")
        File(plugin, "main.js").writeText(oldMainOf("0.7.0").take(1_000))
        val broken = folder().look()!!
        assertEquals(broken, folder().look(broken))
        assertEquals(1, reads)

        plugin.renameTo(File(vault, ".obsidian/plugins/moved"))
        val moved = folder().look(broken)!!
        assertEquals(2, reads)
        assertEquals(moved, folder().look(moved))
        assertEquals(2, reads)
    }

    @Test
    fun `a dev build is left alone`() {
        code(plugin, "0.7.0")
        val kept = checkTwice().record
        val dev = "let a = 1;\n".repeat(20_000) + "module.exports = OxidianPlugin;\n\n//# sourceMappingURL=data:application/json;charset=utf-8;base64," + "eyJ2".repeat(50_000) + "fQ=="
        File(plugin, "main.js").writeText(dev)
        val seen = check(kept)
        now += SETTLE_MS
        val after = check(seen.record)
        assertFalse(after.repaired)
        assertNull(after.record!!.look.problem)
        assertEquals(dev, File(plugin, "main.js").readText())
    }

    @Test
    fun `a damaged copy is never put in the vault`() {
        code(plugin, "0.7.0")
        val kept = checkTwice().record
        temp.root.resolve("copies").walk().first { it.name == "main.js" }.appendText("x")
        assertNull(copy.intact())
        download = { release("0.7.1") }
        plugin.deleteRecursively()
        val seen = check(kept)
        now += SETTLE_MS
        assertTrue(check(seen.record).repaired)
        assertEquals("0.7.1", folder().look()!!.version)
    }

    @Test
    fun `no connection asks the person, and tries again after an hour`() {
        ownersVault()
        download = { throw CompanionException("offline", "no network") }
        val failed = checkTwice()
        assertTrue(failed.record!!.help)
        download = { release("0.7.0") }
        now += RETRY_MS - 1
        assertFalse(check(failed.record).repaired)
        now += 1
        assertTrue(check(failed.record).repaired)
    }

    @Test
    fun `a plugin list that can't be read is left as it is`() {
        plugin.deleteRecursively()
        list.writeText("""["obsidian42-brat", "omni""")
        val seen = checkTwice()
        assertFalse(seen.repaired)
        assertEquals(Asked.SWITCH_ON, ask(seen.record).first)
        assertEquals("""["obsidian42-brat", "omni""", list.readText())
        assertEquals("0.7.0", folder().look()!!.version)
    }

    @Test
    fun `an Oxidian that is whole and on needs nothing, one switched off is switched on when asked`() {
        code(plugin, "0.7.0")
        assertEquals(Asked.FINE, ask().first)
        assertEquals(emptyList<String>(), storage.written)
        list.writeText("[]")
        assertEquals(Asked.REPAIRED, ask().first)
        assertEquals(listOf("community-plugins.json"), storage.written)
        assertEquals(0, downloads)
    }

    @Test
    fun `nothing is said of a folder without Obsidian's settings`() {
        File(vault, ".obsidian").deleteRecursively()
        assertEquals(Checked(null), check(null))
        try {
            ask()
            fail("repaired a folder that isn't a vault")
        } catch (e: CompanionException) {
            assertEquals("no-obsidian-folder", e.code)
        }
    }

    @Test
    fun `an unchanged folder is judged without reading its files again`() {
        code(plugin, "0.7.0")
        var reads = 0
        val counting = object : VaultStorage by storage {
            override fun read(fileId: String) = storage.read(fileId).also { reads++ }
        }
        val first = PluginFolder(counting, vault.path).look()
        assertEquals(3, reads)
        assertEquals(first, PluginFolder(counting, vault.path).look(first))
        assertEquals(3, reads)
    }
}
