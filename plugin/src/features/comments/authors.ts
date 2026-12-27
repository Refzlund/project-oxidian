import type { Person } from '@oxidian/protocol'
import { colorFromId, isHexColor } from '../../shared/person-color'

/** A comment's `by` when it was written without Oxidian sync (or before signing in). */
export const LOCAL_AUTHOR = 'local'

/** What a comment stores about who wrote it. */
export interface StoredAuthor {
	/** A person id from sync, or `local`. */
	by: string
	/** Their name when they wrote it: shown when the people list doesn't know the id. */
	name: string
}

/** This device's own author settings (Settings → Sync), for `local` comments. */
export interface LocalAuthor {
	/** The name others see on the cursor: the "Your name" setting, or the device's name when that is empty. */
	displayName: string
	/** This person's cursor colour (`shared/person-color.ts`), `#rrggbb`; empty when none is chosen and there is no sync. */
	color: string
}

/** How an author is shown on a pin, an avatar or a card. */
export interface AuthorLook {
	name: string
	/** `#rrggbb`. */
	color: string
	/** They were removed from the vault (shown, but marked as gone). */
	removed: boolean
}

/**
 * @description Who wrote a comment, as shown. A person the people list knows: their name and colour there (a
 *   colour worked out from the id until one of their devices has sent theirs). An id it doesn't know (another
 *   server, or the list not loaded yet): the stored name and a colour worked out from the id. A `local` comment
 *   whose name is this device's display name (or has none) is the user's own: their display name and colour
 *   setting; any other `local` comment (written by someone else without sync) keeps its stored name, with a
 *   colour worked out from that name. The user's own person id (`self`) always takes this device's colour
 *   setting: the server only learns it a moment after it changes, and the list may not have loaded yet, so the
 *   setting is the one answer that is right at once.
 * @param stored - the comment's `by` and `name`
 * @param people - the vault's people, as the server lists them (removed people included); empty without sync
 * @param local - this device's display name and colour setting
 * @param self - this device's sync person id (`SyncController.identity()`), or null without sync
 * @example authorLook({ by: 'p1', name: 'Arthur' }, [{ personId: 'p1', name: 'Arthur R', admin: true, removed: false, color: '#ff0000' }], me)
 *   // { name: 'Arthur R', color: '#ff0000', removed: false }
 */
export function authorLook(stored: StoredAuthor, people: readonly Person[], local: LocalAuthor, self: string | null = null): AuthorLook {
	if (stored.by === LOCAL_AUTHOR) {
		const mine = !stored.name || stored.name === local.displayName
		if (mine) return { name: local.displayName, color: isHexColor(local.color) ? local.color.toLowerCase() : colorFromId(local.displayName), removed: false }
		return { name: stored.name, color: colorFromId(stored.name), removed: false }
	}

	const person = people.find((p) => p.personId === stored.by)
	const own = stored.by === self && isHexColor(local.color) ? local.color.toLowerCase() : null
	if (!person) return { name: stored.name, color: own ?? colorFromId(stored.by), removed: false }
	const color = own ?? (person.color && isHexColor(person.color) ? person.color.toLowerCase() : colorFromId(stored.by))
	return { name: person.name || stored.name, color, removed: person.removed }
}

/** This device's sync person (`SyncController.identity()`), or null without sync. */
export interface SyncIdentity {
	personId: string
	/** The name others see on the cursor. */
	name: string
}

/**
 * @description Who new comments are written as: the sync person, named as the people list names them (the
 *   cursor name until the list is known), or `local` with the display name when this device hasn't joined a vault.
 * @param identity - `SyncController.identity()`
 * @param people - the vault's people, as the server lists them; empty without sync or before they load
 * @param local - this device's display name and colour setting
 */
export function commentAuthor(identity: SyncIdentity | null, people: readonly Person[], local: LocalAuthor): StoredAuthor {
	if (!identity) return { by: LOCAL_AUTHOR, name: local.displayName }
	const listed = people.find((p) => p.personId === identity.personId)?.name
	return { by: identity.personId, name: listed || identity.name }
}
