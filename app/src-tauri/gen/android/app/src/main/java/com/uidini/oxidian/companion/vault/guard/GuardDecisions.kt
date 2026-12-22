package com.uidini.oxidian.companion.vault.guard

import com.uidini.oxidian.companion.core.Updates
import com.uidini.oxidian.companion.core.long
import com.uidini.oxidian.companion.core.str
import com.uidini.oxidian.companion.vault.primaryStoragePath
import org.json.JSONObject

/*
	──────────────────────────────
	   Looking after Oxidian: decisions
	──────────────────────────────
	What one look at a vault's Oxidian leads to: nothing, wait and look again, keep a copy, repair, or ask the person.
	Pure: `GuardDecisionsTest` checks it; FolderGuard.kt carries it out.

	→ KEY: Oxidian is put back without asking ONLY while the vault's plugin list still names it. Obsidian takes a plugin
	  off that list when the person switches it off or uninstalls it, and that is theirs to decide (`mayRepair`).
	→ KEY: one look never proves anything: an update writes the same files, and is broken for a moment in between. The
	  same files must be seen unchanged on two looks some time apart (`settled`), for a repair and for a copy alike.
*/

/** How far apart the two looks are while the app isn't in front. */
const val SETTLE_MS = 2 * 60_000L

/** How far apart they are while the person is in the app. */
const val SETTLE_IN_FRONT_MS = 60_000L

/** How long after a repair that failed the next one is tried by itself. */
const val RETRY_MS = 60 * 60_000L

/** How long after a repair another is made by itself: whatever broke Oxidian again so soon would only do it once more. */
const val AGAIN_MS = 6 * 60 * 60_000L

/** One look at a vault's Oxidian. */
data class Look(
    /** The code files' sizes and times: the same text means nothing was written since. */
    val files: String,
    /** The plugin list's size and time. */
    val list: String,
    /** What is wrong with Oxidian there, for the log; null when it is whole. */
    val problem: String?,
    /** The version its manifest names; null when broken. */
    val version: String?,
    val listed: Listed,
    /** Its main.js has the fix (`MainFile.fixed`): only then is it kept as the good copy. */
    val fixed: Boolean,
    /** The folder in `.obsidian/plugins` it is in: `OXIDIAN_ID`, unless it was unpacked under another name. */
    val folder: String = OXIDIAN_ID,
)

/** What is kept of a vault folder between looks. */
data class FolderRecord(
    val look: Look,
    /** When the folder was first seen as `look` has it, ms since epoch. */
    val since: Long,
    /** The `Look.files` last copied to the app's storage (or passed over, `copyWanted`); null before. */
    val copied: String? = null,
    /** No repair by itself before this, ms since epoch. */
    val notBefore: Long = 0,
    /** The person is asked: Oxidian is missing here and the app doesn't put it back by itself. */
    val help: Boolean = false,
    /** The person closed that card: it stays closed until Oxidian was whole again. */
    val hidden: Boolean = false,
    /** The newest release's version when the last try found it too old to put here (`FIRST_SAFE_OXIDIAN`); null otherwise. */
    val tooOld: String? = null,
) {
    /** @description For the local file. */
    fun toStored(): JSONObject = JSONObject()
        .put("files", look.files).put("list", look.list).putOpt("problem", look.problem).putOpt("version", look.version).put("listed", look.listed.word)
        .put("fixed", look.fixed).put("folder", look.folder)
        .put("since", since).putOpt("copied", copied).put("notBefore", notBefore).put("help", help).put("hidden", hidden).putOpt("tooOld", tooOld)

    companion object {
        /** @description Reads the local file's part; null when incomplete (the folder is then looked at as for the first time). */
        fun fromStored(json: JSONObject?): FolderRecord? {
            json ?: return null
            val look = Look(
                files = json.str("files") ?: return null,
                list = json.str("list") ?: return null,
                problem = json.str("problem"),
                version = json.str("version"),
                listed = Listed.of(json.str("listed")),
                fixed = json.opt("fixed") as? Boolean ?: return null,
                folder = json.str("folder") ?: return null,
            )
            return FolderRecord(look, json.long("since") ?: return null, json.str("copied"), json.long("notBefore") ?: 0L, json.optBoolean("help"), json.optBoolean("hidden"), json.str("tooOld"))
        }
    }
}

/**
 * @description The record after a look: the time it was first seen so stays while nothing changed (a clock set back
 * starts it again), and a whole Oxidian clears what the person was asked.
 */
fun recorded(before: FolderRecord?, look: Look, now: Long): FolderRecord {
    val same = before != null && before.look.files == look.files && before.look.list == look.list && now >= before.since
    val record = before?.copy(look = look, since = if (same) before.since else now) ?: FolderRecord(look, now)
    return if (look.problem == null) record.copy(help = false, hidden = false, tooOld = null) else record
}

/** @description Whether the folder was seen as it is now on two looks far enough apart. */
fun settled(since: Long, now: Long, inFront: Boolean): Boolean = now - since >= if (inFront) SETTLE_IN_FRONT_MS else SETTLE_MS

/** What a look leads to. */
enum class Step {
    /** All is well, and copied. */
    NOTHING,

    /** Seen too short a time to act on. */
    WAIT,

    /** Keep these files as the last good copy. */
    COPY,

    /** Put Oxidian back by itself. */
    REPAIR,

    /** Ask the person (the start screen's card). */
    ASK,
}

/**
 * @description What to do about a folder.
 * @param writable - the app may write into it
 * @param inFront - the person is in the app
 */
fun stepFor(record: FolderRecord, writable: Boolean, now: Long, inFront: Boolean): Step = when {
    record.look.problem == null && record.copied == record.look.files -> Step.NOTHING
    !settled(record.since, now, inFront) -> Step.WAIT
    record.look.problem == null -> Step.COPY
    !writable || !mayRepair(record.look, record.look) || !due(record.notBefore, now) -> Step.ASK
    else -> Step.REPAIR
}

/** @description Whether a repair by itself may be tried now; a time further off than any wait (a clock set back) counts as past. */
private fun due(notBefore: Long, now: Long): Boolean = now >= notBefore || notBefore - now > AGAIN_MS

/**
 * @description Whether the app may put Oxidian back WITHOUT the person asking: it is broken, the vault's plugin list
 * names it, and its files are still as they were when that was decided (a download may have taken a while).
 * → KEY: the one rule that keeps an uninstalled Oxidian uninstalled; asked again right before anything is written.
 */
fun mayRepair(now: Look, decided: Look): Boolean = now.problem != null && now.listed == Listed.YES && now.files == decided.files

/**
 * @description Whether a folder's Oxidian replaces the kept copy: always for the folder the copy came from (the person
 * may have gone back a version); another folder's only when it isn't older.
 */
fun copyWanted(keptFrom: String?, keptVersion: String?, folder: String, version: String): Boolean =
    keptFrom == null || keptVersion == null || keptFrom == folder || !Updates.isNewer(keptVersion, version)

/**
 * @description Whether two folders the storage names are one: the same document, or the same place on the phone's own
 * storage (which Android offers under two roots, `primary:Documents/x` and `home:x`).
 */
fun sameFolder(authority: String?, id: String, otherAuthority: String?, otherId: String): Boolean {
    if (authority == otherAuthority && id == otherId) return true
    val path = primaryStoragePath(authority, id) ?: return false
    return path.equals(primaryStoragePath(otherAuthority, otherId), ignoreCase = true)
}

/** What the start screen and Settings say about Oxidian in the phone's vault (contract `OxidianCare`). */
data class Care(
    /** `missing`, `repaired` or null. */
    val card: String?,
    /** The vault folder the card is about, in words. */
    val location: String?,
    /** Repair opens the folder picker first: the app may not write there yet. */
    val needsFolder: Boolean,
    /** Settings offers "Let the app look after Oxidian". */
    val offer: Boolean,
    /** The newest release's version when it is too old to put back: nothing is until a newer one is out. Null otherwise. */
    val tooOld: String? = null,
    /** The app puts Oxidian back by itself once it can; false when only Repair does. */
    val byItself: Boolean = false,
) {
    /** @description The contract's shape. */
    fun toJson(): JSONObject = JSONObject()
        .put("card", card ?: JSONObject.NULL)
        .put("location", location ?: JSONObject.NULL)
        .put("needsFolder", needsFolder)
        .put("offer", offer)
        .put("tooOld", tooOld ?: JSONObject.NULL)
        .put("byItself", byItself)
}

/** The folder the person is asked about. */
data class Asking(
    /** Where it is, in words. */
    val location: String,
    /** The app may write into it. */
    val writable: Boolean,
    val record: FolderRecord,
)

/**
 * @description What is shown now.
 * @param asking - the folder the person is asked about; null for none
 * @param repairedAt - where Oxidian was put back, until that card is closed; null for nothing to say
 * @param vaultHere - a vault is known on this phone (installed or linked)
 * @param guarded - the app may write into at least one vault folder
 * @param offerHidden - the person said no to the offer
 */
fun careOf(asking: Asking?, repairedAt: String?, vaultHere: Boolean, guarded: Boolean, offerHidden: Boolean): Care {
    // What still needs the person goes before what is done.
    if (asking != null) {
        val byItself = asking.writable && asking.record.look.listed == Listed.YES
        return Care("missing", asking.location, needsFolder = !asking.writable, offer = false, asking.record.tooOld, byItself)
    }
    val offer = vaultHere && !guarded && !offerHidden
    return Care(if (repairedAt != null) "repaired" else null, repairedAt, needsFolder = false, offer = offer)
}
