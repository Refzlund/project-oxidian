package com.uidini.oxidian.companion.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The same cases as `packages/protocol/src/join.test.ts` (the TypeScript these functions port), plus links and
 * answers the TypeScript itself produced (`FROM_TS`), so the two can't drift apart unnoticed.
 */
class JoinLinkTest {
    private val target = JoinLink("https://sync.example.com", "home", "AbCd1234efGH", null)

    @Test
    fun aJoinUrlIsReadWithOrWithoutADownloadAfterIt() {
        assertEquals(target, parseJoinUrl("https://sync.example.com/join/home/AbCd1234efGH"))
        assertEquals(target, parseJoinUrl("https://sync.example.com/join/home/AbCd1234efGH/vault.zip"))
        assertEquals(target, parseJoinUrl("  https://sync.example.com/join/home/AbCd1234efGH  "))
        assertNull(parseJoinUrl("https://sync.example.com/api/vaults/home/claim"))
        assertNull(parseJoinUrl("not a url"))
        assertNull(parseJoinUrl("https://sync.example.com/join/home/%E0%A4%A"))
    }

    @Test
    fun aTargetKeepsOnlyTheOriginAndRefusesAnythingElse() {
        assertEquals(target, joinTarget("https://sync.example.com/", "home", "AbCd1234efGH"))
        assertNull(joinTarget("https://sync.example.com/path", "home", "AbCd1234efGH"))
        assertNull(joinTarget("javascript:alert(1)", "home", "AbCd1234efGH"))
        assertNull(joinTarget("https://sync.example.com", "_server", "AbCd1234efGH"))
        assertNull(joinTarget("https://sync.example.com", "home", "a/b"))
    }

    @Test
    fun theAppsJoinLinkRoundTripsWithTheVaultName() {
        val link = appJoinLink(target.copy(vaultName = "Family & friends"))
        assertEquals(true, link.startsWith("oxidian://join?"))
        assertEquals(target.copy(vaultName = "Family & friends"), parseAppJoinLink(link))
        assertNull(parseAppJoinLink("oxidian://pair?s=x"))
    }

    @Test
    fun aVaultFolderNameIsSafeOnEverySystem() {
        assertEquals("Family Home", vaultFolderName("Family: Home"))
        assertEquals("Ærø Øst", vaultFolderName("Ærø / Øst"))
        assertEquals("hidden", vaultFolderName("  .hidden.  "))
        assertEquals("Vault", vaultFolderName("CON"))
        assertEquals("Vault", vaultFolderName("???"))
        assertEquals(80, vaultFolderName("x".repeat(200)).length)
        // An emoji straddling the cut is dropped whole, never halved (80 characters, 81 UTF-16 units).
        assertEquals("x".repeat(79) + "😀", vaultFolderName("x".repeat(79) + "😀😀"))
    }

    /** Written by join.ts on 2026-12-12 (`bun -e` over `appJoinLink`, `parseJoinUrl`, `vaultFolderName`). */
    @Test
    fun readsWhatTheTypeScriptWrites() {
        assertEquals(
            JoinLink("http://127.0.0.1:8787", "v1", "AbCd1234efGH", "Family & friends"),
            parseAppJoinLink("oxidian://join?s=http%3A%2F%2F127.0.0.1%3A8787&v=v1&c=AbCd1234efGH&n=Family+%26+friends"),
        )
        assertEquals(
            JoinLink("https://sync.example.com", "home", "-_abcdEFGH12", "Ærø / Øst 100%"),
            parseAppJoinLink("oxidian://join?s=https%3A%2F%2Fsync.example.com&v=home&c=-_abcdEFGH12&n=%C3%86r%C3%B8+%2F+%C3%98st+100%25"),
        )
        // And writes it the same way.
        assertEquals(
            "oxidian://join?s=http%3A%2F%2F127.0.0.1%3A8787&v=v1&c=AbCd1234efGH&n=Family+%26+friends",
            appJoinLink(JoinLink("http://127.0.0.1:8787", "v1", "AbCd1234efGH", "Family & friends")),
        )
        // A browser's origin: lower-case, default port dropped; anything after the code ignored.
        assertEquals(target, parseJoinUrl("HTTPS://Sync.Example.COM:443/join/home/AbCd1234efGH"))
        assertEquals(JoinLink("http://127.0.0.1:8787", "v1", "AbCd1234efGH", null), parseJoinUrl("http://127.0.0.1:8787/join/v1/AbCd1234efGH/info"))
        assertEquals(target, parseJoinUrl("https://sync.example.com/join/home/AbCd1234efGH?x=1#y"))
        assertEquals(target, parseJoinUrl("https://user@sync.example.com/join/home/AbCd1234efGH"))
        assertNull(parseJoinUrl("https://sync.example.com/join/home/short"))
        assertEquals(target.copy(vaultName = "Vault"), parseAppJoinLink("oxidian://join?s=https%3A%2F%2Fsync.example.com&v=home&c=AbCd1234efGH"))
        assertNull(parseAppJoinLink("oxidian://join?s=https%3A%2F%2Fsync.example.com%2Fpath&v=home&c=AbCd1234efGH"))
        assertEquals("a b", vaultFolderName("a  b　"))
        assertEquals("Vault", vaultFolderName("lpt1.txt"))
        assertEquals("Vault", vaultFolderName("..."))
        assertEquals("Notes", vaultFolderName("Notes. . "))
        assertEquals(JoinLink("https://sync.example.com:8443", "home", "AbCd1234efGH", null), joinTarget("https://sync.example.com:8443//", "home", "AbCd1234efGH"))
    }

    @Test
    fun eitherShapeIsAJoinLinkAndAPairingLinkIsNeither() {
        assertEquals(target, parseJoinLink("https://sync.example.com/join/home/AbCd1234efGH"))
        assertEquals(target.copy(vaultName = "Home"), parseJoinLink("oxidian://join?s=https%3A%2F%2Fsync.example.com&v=home&c=AbCd1234efGH&n=Home"))
        assertNull(parseJoinLink("oxidian://pair?s=https%3A%2F%2Fsync.example.com&v=home&c=AbCd1234efGH"))
        assertNull(parseJoinLink("oxidian://join?s=https%3A%2F%2Fsync.example.com&v=home&c=AbCd1234efGH&n=%E0%A4%A"))
        assertNull(parseJoinLink("ftp://sync.example.com/join/home/AbCd1234efGH"))
        assertNull(parseJoinLink("https://sync.example.com/join/home/AbCd%2F1234efGH"))
    }

    @Test
    fun serverAddressesBecomeOrigins() {
        assertEquals("https://sync.example.com", serverOrigin(" https://Sync.example.com/ "))
        assertEquals("http://10.0.2.2:8787", serverOrigin("http://10.0.2.2:8787"))
        assertEquals("http://localhost", serverOrigin("http://localhost:80"))
        assertNull(serverOrigin("https://sync.example.com/?x=1"))
        assertNull(serverOrigin("sync.example.com"))
    }
}
