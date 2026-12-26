package com.uidini.oxidian.companion.vault.install

import org.junit.Assert.assertEquals
import org.junit.Test

class ReadyFilesTest {
    /** Without an id of its own, a vault installed where an old one was could have files left out of it read as deleted, for everyone. */
    @Test
    fun theReadyVaultIsWrittenWithTheFoldersOwnIdFirstAndWithoutItsJoinFile() {
        val files = readyFiles(listOf(".obsidian/community-plugins.json" to "Family/.obsidian/community-plugins.json", ".Oxidian/Join.json" to "Family/.Oxidian/Join.json"))
        assertEquals(listOf(ReadyFile(".oxidian/folder-id", null), ReadyFile(".obsidian/community-plugins.json", "Family/.obsidian/community-plugins.json")), files)
    }
}
