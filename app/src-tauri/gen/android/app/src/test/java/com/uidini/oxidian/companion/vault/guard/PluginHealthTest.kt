package com.uidini.oxidian.companion.vault.guard

import com.uidini.oxidian.companion.core.plain
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What counts as a whole Oxidian, and how the vault's plugin list is read and changed. */
class PluginHealthTest {
    /** How a release starts: its module helpers, which name `module.exports` without setting it. */
    private val helpers = "var d=e=>a.call(e,`module.exports`)?e[`module.exports`]:l(t({},`__esModule`)),s=(e,t)=>()=>(t||(e((t={exports:{}}).exports,t,t.exports),e=null),t.exports);"

    /** Code long enough to be read in several parts. */
    private val code = "this.app.workspace.iterateAllLeaves(t=>e.add(t.view));".repeat(12_000)

    private fun problem(text: String) = readMain(text.byteInputStream()).problem

    private fun mainProblem(input: java.io.InputStream) = readMain(input).problem

    @Test
    fun `a manifest counts only when Obsidian would load it as Oxidian`() {
        assertEquals(Manifest("0.7.0", 1), parseManifest("""{"id":"project-oxidian","version":"0.7.0","oxidianProtocol":1}"""))
        // Every build before the field spoke 1.
        assertEquals(Manifest("0.2.0", 1), parseManifest("""{"id":"project-oxidian","version":"0.2.0"}"""))
        assertEquals(Manifest("0.9.0", null), parseManifest("""{"id":"project-oxidian","version":"0.9.0","oxidianProtocol":"2"}"""))
        assertNull(parseManifest(""))
        assertNull(parseManifest("""{"id":"project-oxidian","vers"""))
        assertNull(parseManifest("""{"id":"another","version":"0.7.0"}"""))
        assertNull(parseManifest("""{"id":"project-oxidian"}"""))
    }

    @Test
    fun `a release and a dev build are whole`() {
        // How every release from 0-1-0 to 0-7-0 ends.
        assertNull(problem(helpers + code + "newest Obsidian.`}module.exports=G_i;"))
        assertNull(problem(helpers + code + "newest Obsidian.`}module.exports=G_i"))
        // How `bun run dev` ends: an inline source map on one line of megabytes, without a `;`.
        val map = "\n}\nmodule.exports = OxidianPlugin;\n\n//# sourceMappingURL=data:application/json;charset=utf-8;base64," + "eyJ2ZXJzaW9uIjoz".repeat(200_000)
        assertNull(problem(code + map + "fQ=="))
        // Cut off inside the map, all of its code is there.
        assertNull(problem(code + map))
    }

    @Test
    fun `any way of setting exports, anywhere, counts as whole`() {
        for (sets in listOf("module.exports=a", "module . exports = a", "module[\"exports\"]=a", "exports.default=a", "exports['default'] = a", "Object.defineProperty(exports,\"x\",{})", "__export(exports, {})", "Object.assign(module.exports, a)")) {
            assertNull(sets, problem("$sets;\n$code"))
            assertNull(sets, problem("$code\n$sets"))
        }
    }

    @Test
    fun `exports set where two parts of the file meet are seen`() {
        val sets = "}module.exports=G_i;"
        // The file is read 256 KB at a time.
        for (over in 0..sets.length) assertNull("$over", problem("a".repeat(256 * 1024 - over) + sets))
    }

    @Test
    fun `main js that exports nothing was cut off`() {
        val whole = helpers + code + "}module.exports=G_i;"
        for (cut in listOf(0, 1, 1_000, helpers.length, whole.length / 2, whole.length - 10, whole.length - 20)) {
            assertNotNull("cut at $cut", problem(whole.take(cut)))
        }
        // Another module's exports, or a comparison, are not the file's.
        assertNotNull(problem("$code t.exports=a;"))
        assertNotNull(problem("$code module.exports==a;"))
    }

    @Test
    fun `the fix is seen wherever it is, and says nothing of whether main js is whole`() {
        fun fixed(text: String) = readMain(text.byteInputStream()).fixed
        val key = "at=`own-code-written`,"
        // Before the exports, after them, and where two parts of the file meet.
        assertTrue(fixed("$key$code;module.exports=a;"))
        assertTrue(fixed("module.exports=a;$code$key"))
        for (over in 0..key.length) assertTrue("$over", fixed("module.exports=a;" + "a".repeat(256 * 1024 - 17 - over) + key))
        assertFalse(fixed(code + "module.exports=a;"))
        assertFalse(fixed("own-code-writte$code"))
        // Without it a build is whole, and cut off it is broken with it.
        assertNull(problem(code + "module.exports=a;"))
        assertNotNull(problem(key + code))
        // The exports are still looked for once the fix was seen, parts earlier.
        assertNull(problem("$key$code;module.exports=a;"))
    }

    @Test
    fun `main js with blocks of zeros is broken`() {
        val whole = (code + "module.exports=a;").toByteArray()
        val zeros = ByteArray(4096)
        assertNotNull(mainProblem((zeros + whole).inputStream()))
        assertNotNull(mainProblem((whole + zeros).inputStream()))
        assertNotNull(mainProblem(ByteArray(300 * 1024).inputStream()))
        // The end lost to zeros a part and more long.
        assertNotNull(mainProblem((whole + ByteArray(300 * 1024)).inputStream()))
        assertNull(mainProblem(whole.inputStream()))
    }

    @Test
    fun `the plugin list says on, off, or can't be read`() {
        assertEquals(Listed.YES, listedIn("""["obsidian42-brat", "project-oxidian"]"""))
        assertEquals(Listed.NO, listedIn("""["obsidian42-brat"]"""))
        // Another plugin whose id only contains Oxidian's.
        assertEquals(Listed.NO, listedIn("""["project-oxidian-extra"]"""))
        assertEquals(Listed.NO, listedIn("[]"))
        assertEquals(Listed.NO, listedIn(null))
        assertEquals(Listed.NO, listedIn(" "))
        assertEquals(Listed.UNREADABLE, listedIn("""["obsidian42-brat", "proj"""))
        assertEquals(Listed.UNREADABLE, listedIn("""{"a":1}"""))
        assertEquals(Listed.UNREADABLE, Listed.of(null))
    }

    @Test
    fun `switching Oxidian on keeps every other entry in its place`() {
        val edit = switchedOn("""["obsidian42-brat", "tray", 7, "omnisearch"]""") as ListEdit.Write
        assertEquals(listOf("obsidian42-brat", "tray", 7, "omnisearch", "project-oxidian"), plain(JSONArray(edit.text)))
        assertEquals(ListEdit.Unchanged, switchedOn("""["project-oxidian", "tray"]"""))
        assertEquals(listOf("project-oxidian"), plain(JSONArray((switchedOn(null) as ListEdit.Write).text)))
        // A list cut short may have held anything: it isn't written over.
        assertEquals(ListEdit.Unreadable, switchedOn("""["obsidian42-brat", "tr"""))
    }
}
