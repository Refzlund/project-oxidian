package com.uidini.oxidian.companion.vault.install

import com.uidini.oxidian.companion.core.jsTrim
import com.uidini.oxidian.companion.core.vaultFolderName
import com.uidini.oxidian.companion.vault.DocumentTree

/*
	──────────────────────────────
	   Which folder is the vault, and its name
	──────────────────────────────
	The decisions behind the confirm screen's "Your vault goes in …", apart from Android so `FolderChoiceTest` checks
	them:
	  • An EMPTY folder picked IS the vault: used in place, by its own name (the owner made "Vault", went in, and tapped
	    "Use this folder"). A folder with anything in it gets a vault-named folder inside it instead, so the vault is
	    never mixed into other files.
	  • The person may name that inside folder (one field under the path). In place the name is the picked folder's
	    own, and can't be changed from here: see the GOTCHA.

	→ GOTCHA: renaming the picked folder itself would cut the app off from it. Android's own storage names a folder by
	  its path (`primary:Documents/Vault`), and the permission the app keeps is for that path; after a rename the
	  folder's id is another path, outside the permission, so every write (and a rename back) is refused. Reasoned from
	  how the provider names documents; not measured on a device. A folder INSIDE the picked one can be renamed freely.
	→ KEY: what an earlier run of this same install wrote is not "something in it": a re-pick of the vault folder it
	  made (or of the folder that holds it) goes on with that folder.
*/

/** Where the vault goes in the picked folder. */
enum class Placement {
    /** The picked folder is the vault. */
    IN_PLACE,

    /** A vault-named folder inside the picked one. */
    SUBFOLDER,
}

/**
 * @description Whether the picked folder is the vault itself.
 * @param pickedId - the picked folder's document id
 * @param entries - how many files and folders it holds now
 * @param earlierFolderId - the vault folder an earlier run of this same install made or used (same server and vault,
 *   not finished), or null: picking it again goes on with it, whatever that run wrote into it
 * @param volumeRoot - the picked folder is a whole storage (the phone's, an SD card's): never the vault itself
 */
fun placement(pickedId: String, entries: Int, earlierFolderId: String?, volumeRoot: Boolean): Placement = when {
    earlierFolderId == pickedId -> Placement.IN_PLACE
    volumeRoot -> Placement.SUBFOLDER
    entries == 0 -> Placement.IN_PLACE
    else -> Placement.SUBFOLDER
}

/**
 * @description Whether a tree's document id is a whole storage rather than a folder on it (`primary:`, `1234-ABCD:`,
 * Android's own storage provider), so it is never taken for an empty vault folder.
 */
fun isVolumeRoot(treeDocumentId: String): Boolean {
    val colon = treeDocumentId.indexOf(':')
    return colon >= 0 && treeDocumentId.substring(colon + 1).trim('/').isEmpty()
}

/** A typed folder name, checked: the name to use, or why it can't be one. */
data class NameCheck(
    /** The name as it will be used (trimmed); null when it can't be. */
    val name: String?,
    /** Why not, in the person's words; null when it can. */
    val problem: String?,
)

/**
 * @description Checks a name typed for the vault folder against `vaultFolderName`'s rules (the vault's folder on every
 * system Obsidian runs on): it must already be such a name once trimmed, never silently changed into one.
 */
fun folderNameCheck(typed: String): NameCheck {
    val trimmed = jsTrim(typed)
    if (trimmed.isEmpty()) return NameCheck(null, "Type a name for the folder.")
    if (vaultFolderName(trimmed) != trimmed) {
        return NameCheck(null, "That name can’t be a folder on every phone and computer. Leave out < > : \" / \\ | ? *, don’t start or end it with a dot, and keep it under 80 characters.")
    }
    return NameCheck(trimmed, null)
}

/** What already stands at a name in the picked folder. */
enum class NameSlot {
    /** Nothing: the folder is made. */
    FREE,

    /** An empty folder: used as it is (the person may have made it for the vault). */
    EMPTY_FOLDER,

    /** The vault folder an earlier run of this install made: it goes on with it. */
    OURS,

    /** A file, or a folder with something in it. */
    TAKEN,
}

/**
 * @description What a name in the picked folder would be.
 * @param existing - what has that name already (in any letter case: the storage ignores case), or null
 * @param empty - whether `existing`, a folder, holds nothing
 * @param ownFolderId - the vault folder an earlier run of this install made, or null
 */
internal fun nameSlot(existing: DocumentTree.Child?, empty: Boolean, ownFolderId: String?): NameSlot = when {
    existing == null -> NameSlot.FREE
    existing.id == ownFolderId -> NameSlot.OURS
    existing.isFolder && empty -> NameSlot.EMPTY_FOLDER
    else -> NameSlot.TAKEN
}

/**
 * @description Where the vault folder's parent is, in words, for the confirm screen's path as the name is typed
 * (`Documents` for `Documents/Family`); null in place (the name isn't the person's to type) or when unknown.
 */
fun parentWords(location: String?, folder: String?, inPlace: Boolean): String? {
    if (inPlace || location == null || folder == null) return null
    val suffix = "/$folder"
    return if (location.endsWith(suffix)) location.removeSuffix(suffix) else null
}

/** What the install's folder step does (InstallRun's `folder`). */
enum class FolderStep {
    /** The vault folder an earlier run made or used is still there: go on with it. */
    REUSE,

    /** The picked folder is the vault: use it, by its own name; nothing is made. */
    IN_PLACE,

    /** An empty folder stands at the vault's name inside the picked one: use it as it is. */
    USE_EMPTY,

    /** Make the vault folder inside the picked one. */
    MAKE,
}

/**
 * @description The folder step's decision.
 * @param knownExists - the vault folder the state names (`folderId`) is still a folder there
 * @param inPlace - the picked folder is the vault (`InstallState.inPlace`)
 * @param emptyAtName - an empty folder stands at the vault's (free) name inside the picked one
 */
fun folderStep(knownExists: Boolean, inPlace: Boolean, emptyAtName: Boolean): FolderStep = when {
    knownExists -> FolderStep.REUSE
    inPlace -> FolderStep.IN_PLACE
    emptyAtName -> FolderStep.USE_EMPTY
    else -> FolderStep.MAKE
}

/**
 * @description The state after the vault folder (inside the picked one) is renamed before the install starts.
 * @param renamedId - the earlier run's folder, renamed with it; null when there was none, or an empty folder standing
 *   at the new name is used instead: then nothing of an earlier run's is in the vault folder, so the files and the
 *   Oxidian in it are to do again
 */
fun renamedState(state: InstallState, name: String, renamedId: String?, location: String, path: String?): InstallState {
    val keeps = renamedId != null
    return state.copy(
        folder = name,
        folderId = renamedId,
        location = location,
        path = path,
        folderDone = keeps && state.folderDone,
        seedMade = state.seedMade.takeIf { keeps },
        filesDone = keeps && state.filesDone,
        progress = state.progress.takeIf { keeps },
        leftToPlugin = if (keeps) state.leftToPlugin else 0,
        notesOnly = keeps && state.notesOnly,
    )
}

/**
 * @description A warning for an in-place vault whose own name breaks `vaultFolderName`'s rules (it is used anyway:
 * the person named the folder, and renaming it here would cut the app off from it); null when the name is fine.
 */
fun inPlaceNameWarning(folder: String?, inPlace: Boolean): String? {
    if (!inPlace || folder == null || folderNameCheck(folder).problem == null) return null
    return "“$folder” may not work as a folder on every computer (it has < > : \" / \\ | ? *, starts or ends with a dot, or is long). It works on this phone; to sync it to a computer, you may need another name."
}
