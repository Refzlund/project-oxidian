package com.uidini.oxidian.companion.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The free APK's updater: reading GitHub's latest release, comparing versions, reading SHA256SUMS. */
class UpdatesTest {
    private val repo = "Refzlund/oxidian-companion"
    private val github = "https://github.com"
    private val download = "$github/$repo/releases/download/v0.2.0"

    /** A release as GitHub's `releases/latest` answers it, with the given assets (name to address). */
    private fun release(tag: String = "v0.2.0", vararg assets: Pair<String, String>, draft: Boolean = false, pre: Boolean = false) = JSONObject()
        .put("tag_name", tag)
        .put("body", "What's new")
        .put("html_url", "$github/$repo/releases/tag/$tag")
        .put("draft", draft)
        .put("prerelease", pre)
        .put("assets", JSONArray(assets.map { (name, url) -> JSONObject().put("name", name).put("browser_download_url", url).put("size", 1234) }))

    private val apk = "oxidian-companion-0.2.0.apk" to "$download/oxidian-companion-0.2.0.apk"
    private val sums = "SHA256SUMS" to "$download/SHA256SUMS"

    @Test
    fun aReleaseWithAnApkAndItsChecksumsOffersAnUpdate() {
        val found = Updates.parseRelease(release("v0.2.0", apk, sums), repo, github)!!
        assertEquals("0.2.0", found.version)
        assertEquals("oxidian-companion-0.2.0.apk", found.apkName)
        assertEquals(apk.second, found.apkUrl)
        assertEquals(sums.second, found.sumsUrl)
        assertEquals(1234L, found.apkSize)
        assertEquals(found, Release.fromJson(found.toJson()))
    }

    @Test
    fun aReleaseWithoutAnApkOrWithoutChecksumsOffersNothing() {
        assertNull(Updates.parseRelease(release("v0.2.0", sums), repo, github))
        assertNull(Updates.parseRelease(release("v0.2.0", apk), repo, github))
    }

    @Test
    fun draftsAndPreReleasesOfferNothing() {
        assertNull(Updates.parseRelease(release("v0.2.0", apk, sums, draft = true), repo, github))
        assertNull(Updates.parseRelease(release("v0.2.0", apk, sums, pre = true), repo, github))
    }

    @Test
    fun anAssetFromAnywhereButTheRepositorysOwnReleasesIsRefused() {
        val elsewhere = "oxidian-companion-0.2.0.apk" to "https://example.com/oxidian-companion-0.2.0.apk"
        val otherRepo = "oxidian-companion-0.2.0.apk" to "$github/someone/else/releases/download/v0.2.0/a.apk"
        // A look-alike host that merely starts with the same letters.
        val lookAlike = "oxidian-companion-0.2.0.apk" to "https://github.com.example.com/$repo/releases/download/v0.2.0/a.apk"
        for (bad in listOf(elsewhere, otherRepo, lookAlike)) assertNull(Updates.parseRelease(release("v0.2.0", bad, sums), repo, github))
        assertFalse(Updates.trustedDownload(apk.second, "", github))
    }

    @Test
    fun aChecksumFileFromAnywhereButTheRepositorysOwnReleasesIsRefusedToo() {
        val sumsElsewhere = "SHA256SUMS" to "https://example.com/SHA256SUMS"
        assertNull(Updates.parseRelease(release("v0.2.0", apk, sumsElsewhere), repo, github))
        // And on a stored release, read back before downloading.
        val good = Updates.parseRelease(release("v0.2.0", apk, sums), repo, github)!!
        assertNull(Updates.addressRefusal(good, repo, github))
        assertEquals(Refusal.UNTRUSTED_ADDRESS, Updates.addressRefusal(good.copy(sumsUrl = sumsElsewhere.second), repo, github))
        assertEquals(Refusal.UNTRUSTED_ADDRESS, Updates.addressRefusal(good.copy(apkUrl = "https://example.com/a.apk"), repo, github))
    }

    @Test
    fun theApkNamedForTheVersionIsTakenOverAnyOther() {
        val other = "notes.apk" to "$download/notes.apk"
        assertEquals("oxidian-companion-0.2.0.apk", Updates.parseRelease(release("v0.2.0", other, apk, sums), repo, github)!!.apkName)
        assertEquals("notes.apk", Updates.parseRelease(release("v0.2.0", other, sums), repo, github)!!.apkName)
    }

    @Test
    fun theRepositorysNameMatchesWithoutRegardToCapitals() {
        // GitHub's names don't care; the address GitHub gives may differ from the build's setting.
        assertTrue(Updates.trustedDownload("$github/refzlund/Oxidian-Companion/releases/download/v1/a.apk", repo, github))
    }

    @Test
    fun aDownloadReachesTheInstallerOnlyWhenEveryCheckPasses() {
        val sha = "c".repeat(64)
        val app = "com.uidini.oxidian.companion"
        assertNull(Updates.refusal(sha, sha.uppercase(), app, app, sameSigner = true))
        assertEquals(Refusal.NO_CHECKSUM, Updates.refusal(null, sha, app, app, sameSigner = true))
        assertEquals(Refusal.WRONG_CHECKSUM, Updates.refusal(sha, "d".repeat(64), app, app, sameSigner = true))
        assertEquals(Refusal.OTHER_APP, Updates.refusal(sha, sha, "com.example.other", app, sameSigner = true))
        assertEquals(Refusal.OTHER_APP, Updates.refusal(sha, sha, null, app, sameSigner = true))
        assertEquals(Refusal.OTHER_SIGNER, Updates.refusal(sha, sha, app, app, sameSigner = false))
    }

    @Test
    fun versionsCompareNumberByNumber() {
        assertTrue(Updates.isNewer("0.2.0", "0.1.0"))
        assertTrue(Updates.isNewer("v0.10.0", "0.9.3"))
        assertTrue(Updates.isNewer("1.0", "0.99.99"))
        assertTrue(Updates.isNewer("0.1.1", "0.1"))
        assertFalse(Updates.isNewer("0.1.0", "0.1.0"))
        assertFalse(Updates.isNewer("0.1", "0.1.0"))
        assertFalse(Updates.isNewer("0.1.0", "0.2.0"))
        // A suffix doesn't count.
        assertFalse(Updates.isNewer("0.2.0-beta", "0.2.0"))
    }

    @Test
    fun theChecksumIsReadForTheApkByName() {
        val a = "a".repeat(64)
        val b = "B".repeat(64)
        val text = "$a  other.apk\n$b *oxidian-companion-0.2.0.apk\nnot a line\n"
        assertEquals("b".repeat(64), Updates.checksumFor(text, "oxidian-companion-0.2.0.apk"))
        assertEquals(a, Updates.checksumFor(text, "other.apk"))
        assertNull(Updates.checksumFor(text, "missing.apk"))
        assertNull(Updates.checksumFor("short  oxidian-companion-0.2.0.apk", "oxidian-companion-0.2.0.apk"))
    }
}
