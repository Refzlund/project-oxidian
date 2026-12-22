package com.uidini.oxidian.companion.vault.guard

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

/** Which GitHub release may go into a vault. */
class PluginReleaseTest {
    private val downloads = "https://github.com"
    private val hash = "ab".repeat(32)

    private fun asset(name: String, digest: String? = "sha256:$hash", at: String = "$downloads/$PLUGIN_REPO/releases/download/0.7.0/$name") =
        JSONObject().put("name", name).put("size", 100).putOpt("digest", digest).put("browser_download_url", at)

    private fun release(vararg assets: JSONObject) = JSONObject().put("tag_name", "0.7.0").put("assets", JSONArray(assets.toList()))

    private fun parse(json: JSONObject) = parsePluginRelease(json, downloads)

    @Test
    fun `the three files are taken with their digests, anything else is left`() {
        val release = parse(release(asset("main.js"), asset("manifest.json"), asset("styles.css"), asset("notes.txt")))!!
        assertEquals("0.7.0", release.version)
        assertEquals(listOf("main.js", "manifest.json", "styles.css"), release.files.map { it.name })
        assertEquals(hash, release.files[0].sha256)
        assertEquals(300, release.bytes)
        assertNotNull(parse(release(asset("main.js"), asset("manifest.json"))))
    }

    @Test
    fun `a release that can't be trusted whole is refused`() {
        assertNull(parse(release(asset("main.js", digest = null), asset("manifest.json"))))
        assertNull(parse(release(asset("main.js", digest = "sha1:abc"), asset("manifest.json"))))
        assertNull(parse(release(asset("main.js"), asset("manifest.json"), asset("styles.css", digest = null))))
        assertNull(parse(release(asset("main.js", at = "https://example.com/main.js"), asset("manifest.json"))))
        assertNull(parse(release(asset("main.js", at = "$downloads/someone/else/releases/download/0.7.0/main.js"), asset("manifest.json"))))
        assertNull(parse(release(asset("main.js"), asset("main.js"), asset("manifest.json"))))
        assertNull(parse(release(asset("main.js"), asset("manifest.json")).put("prerelease", true)))
        assertNull(parse(release(asset("main.js"), asset("manifest.json")).put("draft", true)))
    }

    @Test
    fun `a release without the plugin is refused`() {
        assertNull(parse(release(asset("dan.traineddata.gz"), asset("eng.traineddata.gz"))))
        assertNull(parse(release(asset("main.js"))))
        assertNull(parse(release(asset("manifest.json"), asset("styles.css"))))
    }

    @Test
    fun `a file that isn't the one GitHub has refuses the download`() {
        val release = parse(release(asset("main.js"), asset("manifest.json")))!!
        val dir = java.io.File("unused")
        assertEquals(setOf("main.js", "manifest.json"), fetchRelease(release, dir) { _, _ -> hash }.keys)
        assertThrows(java.io.IOException::class.java) { fetchRelease(release, dir) { url, _ -> if (url.endsWith("main.js")) hash else "cd".repeat(32) } }
    }

    @Test
    fun `the manifest must be the release's, and speak the server's protocol`() {
        val manifest = """{"id":"project-oxidian","version":"0.7.0","oxidianProtocol":1}"""
        assertNull(releaseRefusal(manifest, "0.7.0", 1))
        assertNotNull(releaseRefusal(manifest, "0.8.0", 1))
        assertNotNull(releaseRefusal(manifest, "0.7.0", 2))
        assertNotNull(releaseRefusal("""{"id":"other","version":"0.7.0"}""", "0.7.0", 1))
        assertNotNull(releaseRefusal("""{"id":"project-oxidian","version":"0.7.0","oxidianProtocol":null}""", "0.7.0", 1))
        // No field: it speaks 1.
        assertNull(releaseRefusal("""{"id":"project-oxidian","version":"0.7.0"}""", "0.7.0", 1))
    }
}
