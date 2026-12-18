package com.uidini.oxidian.companion.core

import com.uidini.oxidian.companion.vault.VaultText
import com.uidini.oxidian.companion.vault.textHash
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/*
	──────────────────────────────
	   The vault on this phone, linked
	──────────────────────────────
	When the paired vault is also in Obsidian on this phone, the app reads note texts from its folder instead of
	keeping copies (Docs/Phone sees the whole vault (plan).md, part 4, option A). The server still decides which
	notes the calendar needs and sends their properties; only texts move to the vault. Pure (no Android), so the
	JVM tests (`VaultLinkTest`) check the decisions; `Core` and `VaultReader` do the reading.

	→ KEY: the folder is trusted only while Oxidian in it says it syncs THIS vault as THIS person: the plugin keeps
	  `PAIRED_FILE` there (`{server, vault, person}`; `.oxidian/` never syncs, so it is that device's own). Any
	  other state (no marker yet, another vault, the folder or the permission gone) is "not linked": the app works
	  as without a vault, from its next fetch (texts are asked for again then; one it can't make waits for the
	  connection).
	→ KEY: what changes while linked: the calendar and its views are asked WITHOUT texts (`text: false`); Ink notes
	  come with theirs from their own small subscription (`inkSpec`), as do Note widgets' notes. Those texts still
	  come because the server says a note changed only when something it SENDS changed (`signature` in
	  server/src/core/subscriptions.ts: path, properties, text; never `mtime`): without them a drawing or to-do
	  changed elsewhere, or by this phone's own edits, would never reach the widgets while Obsidian on the phone is
	  closed (it syncs only while open). They are kept only where the vault's copy differs (`dedupedItems`): a note
	  the vault holds exactly as sent is stored without its text, with that text's fingerprint (`IN_VAULT_KEY`).
	→ KEY: a dropped text is read from the vault only while the vault's file still has that fingerprint (`inVault`).
	  The phone's Oxidian changes files no server change tells of: an "On demand" note becomes a placeholder holding
	  only its properties, "Not on this device" deletes it, a note edited in Obsidian here is newer. Any of those
	  reads as `Changed`, and the subscription is fetched whole again (its texts come back, and are dropped again
	  only where the vault holds them).
	→ An event's own text (the event page) is read from the vault when asked for (`Core.noteText`, `vaultCopyServing`);
	  when the vault lacks the note, holds only its properties (a placeholder looks the same as a note without a
	  body), or is older than the server's version, the server's is fetched for that one note and not kept.
	→ GOTCHA: the server's `mtime` moves only when what it SENDS changes, so for a note asked without its text that
	  is its properties: an edit to an event's text made elsewhere shows on the event page once Obsidian on this
	  phone has synced it. Telling that sooner needs the server to send a fingerprint of the text.
*/

/**
 * The plugin's marker in a vault it syncs, relative to the vault folder (`PAIRED_FILE` in packages/protocol):
 * `{"server": "…", "vault": "…", "person": "…"}`. Never synced (`.oxidian/`).
 */
const val PAIRED_FILE = ".oxidian/paired.json"

/** The record key saying some of its items' texts are in the vault rather than stored. */
const val DEDUPED_KEY = "deduped"

/**
 * The item key saying its text was the vault's copy exactly, so it isn't stored: read it from the vault while the
 * vault's file still has this fingerprint (`textHash`), its value.
 */
const val IN_VAULT_KEY = "inVault"

/** Whether the linked folder can be read for texts now (contract `VaultLink.state`). */
enum class LinkState(
    /** The word the contract uses. */
    val word: String,
) {
    /** Oxidian in the folder syncs this vault as this person: texts are read from it. */
    LINKED("linked"),

    /** No marker yet (Oxidian there hasn't joined, or is a release before the marker): texts come from the server. */
    WAITING("waiting"),

    /** The folder's Oxidian syncs another vault, or this one as someone else: texts come from the server. */
    OTHER("other"),

    /** The folder or the app's permission to read it is gone: texts come from the server. */
    LOST("lost"),
}

/** The vault folder the app reads texts from. */
data class LinkedVault(
    /** The tree the person granted (`ACTION_OPEN_DOCUMENT_TREE`'s answer), as a string. */
    val tree: String,
    /** The vault folder's document id within that tree (the tree itself, or a folder the app made in it). */
    val root: String,
    /** The vault folder's name. */
    val folder: String,
    /** Where it is, for people (`Documents/Family`). */
    val location: String,
    /** When it was linked, ms since epoch. */
    val at: Long,
) {
    /** @description For the local file. */
    fun toStored(): JSONObject = JSONObject().put("tree", tree).put("root", root).put("folder", folder).put("location", location).put("at", at)

    companion object {
        /** @description Reads the local file's part; null when incomplete. */
        fun fromStored(json: JSONObject?): LinkedVault? {
            json ?: return null
            return LinkedVault(
                tree = json.str("tree") ?: return null,
                root = json.str("root") ?: return null,
                folder = json.str("folder") ?: return null,
                location = json.str("location") ?: json.str("folder") ?: return null,
                at = json.long("at") ?: 0L,
            )
        }
    }
}

/**
 * @description Whether a folder's marker vouches for it: `LINKED` when it names the paired server and vault (and
 * person, when both say one); `OTHER` when it names another; `WAITING` when there is none, or it can't be read (it
 * can't vouch either way).
 * @param text - the marker's text (`PAIRED_FILE`), or null when the folder has none
 * @param pairing - the app's pairing
 * @example markerVerdict("""{"server":"https://s.example","vault":"v1","person":"p1"}""", pairingTo("https://s.example/", "v1", "p1")) == LinkState.LINKED
 */
fun markerVerdict(text: String?, pairing: Pairing): LinkState {
    text ?: return LinkState.WAITING
    val json = try {
        JSONObject(text)
    } catch (e: JSONException) {
        // RECOVER: a damaged marker vouches for nothing; the plugin writes it again on its next start.
        return LinkState.WAITING
    }
    val server = json.str("server")?.let(::serverOrigin) ?: return LinkState.WAITING
    val vault = json.str("vault")?.takeIf { it.isNotEmpty() } ?: return LinkState.WAITING
    if (server != serverOrigin(pairing.server) || vault != pairing.vaultId) return LinkState.OTHER
    val person = json.str("person")?.takeIf { it.isNotEmpty() }
    // Another person of the same vault sees other notes, some maybe at the same paths.
    if (person != null && pairing.personId.isNotEmpty() && person != pairing.personId) return LinkState.OTHER
    return LinkState.LINKED
}

/**
 * @description Items with each text the vault holds exactly dropped, marked with that text's fingerprint
 * (`IN_VAULT_KEY`); a text the vault lacks or holds differently (it hasn't caught up) is kept. An item without a text
 * keeps its mark.
 * @param items - a subscription's items (not changed)
 * @param vault - the vault's text of each path read (a path missing: the vault doesn't have it)
 * @returns new items
 */
fun dedupedItems(items: JSONArray, vault: Map<String, String>): JSONArray {
    val out = JSONArray()
    for (i in 0 until items.length()) {
        val item = items.optJSONObject(i) ?: continue
        val text = item.str("text")
        val path = item.str("path")
        if (text != null && path != null && vault[path] == text) out.put(item.copy().apply { remove("text") }.put(IN_VAULT_KEY, textHash(text)))
        else out.put(item)
    }
    return out
}

/** @description The paths of the items that carry a text: what `dedupedItems` needs read from the vault. */
fun pathsWithText(items: JSONArray): List<String> =
    (0 until items.length()).mapNotNull { i -> items.optJSONObject(i)?.takeIf { it.str("text") != null }?.str("path") }.distinct()

/**
 * @description Marks a record (changing it) as holding texts in the vault when any item has `IN_VAULT_KEY`: such a
 * record is fetched whole when the vault can't be read (`SubscriptionChanges.base`), so the texts come back.
 * @returns the record
 */
fun markDeduped(record: JSONObject): JSONObject {
    val items = record.optJSONArray("items") ?: JSONArray()
    val any = (0 until items.length()).any { items.optJSONObject(it)?.has(IN_VAULT_KEY) == true }
    if (any) record.put(DEDUPED_KEY, true) else record.remove(DEDUPED_KEY)
    return record
}

/** What the vault's file says about a stored item, for its text. */
sealed interface InVault {
    /** The item wasn't stored without its text: its text, if any, is its own. */
    data object NotMarked : InVault

    /** The vault still holds the text exactly as it was dropped. */
    data class Same(val text: String) : InVault

    /** The vault's file changed, went, or became a placeholder since: the text must be fetched again. */
    data object Changed : InVault
}

/**
 * @description Whether a stored item's dropped text is still the vault's: compared by fingerprint, so a file changed
 * without the server knowing (a placeholder, a deletion, an edit in Obsidian here) is never taken for it.
 * @param item - the stored item
 * @param copy - the vault's file at the item's path; null when the vault lacks it or can't be read now
 */
fun inVault(item: JSONObject, copy: VaultText?): InVault {
    val hash = item.str(IN_VAULT_KEY) ?: return InVault.NotMarked
    return if (copy != null && copy.hash == hash) InVault.Same(copy.text) else InVault.Changed
}

/**
 * @description Drops the texts of a record's items that `keep` doesn't pick (changing the record). A record that lost
 * any is due for a whole fetch (`full` 0, as `SubscriptionChanges.base` reads it), so a fetch made without a linked
 * vault brings them back rather than asking for changes only.
 * @returns whether anything was dropped
 */
fun dropTexts(record: JSONObject, keep: (JSONObject) -> Boolean): Boolean {
    val items = record.optJSONArray("items") ?: return false
    var changed = false
    for (i in 0 until items.length()) {
        val item = items.optJSONObject(i) ?: continue
        if (item.has("text") && !keep(item)) {
            item.remove("text")
            changed = true
        }
    }
    if (changed) record.put("full", 0L)
    return changed
}

/**
 * @description Whether the vault's copy of a note can stand for the server's by time: it changed no earlier than the
 * server's version did. The phone's Obsidian writes a synced note when it arrives, after it changed elsewhere, so an
 * older file hasn't caught up yet.
 * → GOTCHA: the server's `mtime` moves only when what it sends changes (see the file note), so for a note asked
 *   without its text this catches a vault behind on its properties, not on its text.
 * @param vaultModified - the vault file's last change, ms
 * @param serverMtime - the server item's `mtime`, ms; null when unknown (then the vault's copy is taken)
 */
fun vaultCopyIsCurrent(vaultModified: Long, serverMtime: Long?): Boolean = serverMtime == null || vaultModified >= serverMtime

/**
 * @description Whether a note has anything after its properties: a placeholder ("On demand", not downloaded here) has
 * only its frontmatter, as does a note that is only properties; only the server can tell them apart.
 */
fun hasBody(text: String): Boolean {
    val lines = text.split('\n')
    if (lines.firstOrNull()?.removeSuffix("\r") != "---") return text.isNotBlank()
    val end = (1 until lines.size).firstOrNull { lines[it].removeSuffix("\r").let { l -> l == "---" || l == "..." } } ?: return true
    return lines.drop(end + 1).any { it.isNotBlank() }
}

/**
 * @description The vault's copy of a stored note to show for it without asking the server, or null when the server's
 * must be fetched: the text dropped as the vault's while the vault still holds it (`inVault`); for a note fetched
 * without its text, a copy with a body (`hasBody`) no older than the server's version (`vaultCopyIsCurrent`).
 * @param item - the stored item (`mtime`, maybe `IN_VAULT_KEY`)
 * @param copy - the vault's file at its path; null when the vault lacks it
 */
fun vaultCopyServing(item: JSONObject, copy: VaultText?): String? = when (val held = inVault(item, copy)) {
    is InVault.Same -> held.text
    InVault.Changed -> null
    InVault.NotMarked -> copy?.takeIf { hasBody(it.text) && vaultCopyIsCurrent(it.modified, item.long("mtime")) }?.text
}
