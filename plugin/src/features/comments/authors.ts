import type { Person } from '@oxidian/protocol'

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
	/** The "Cursor colour" setting, `#rrggbb`. */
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

const HEX = /^#[0-9a-fA-F]{6}$/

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
		if (mine) return { name: local.displayName, color: HEX.test(local.color) ? local.color.toLowerCase() : colorFromId(local.displayName), removed: false }
		return { name: stored.name, color: colorFromId(stored.name), removed: false }
	}

	const person = people.find((p) => p.personId === stored.by)
	const own = stored.by === self && HEX.test(local.color) ? local.color.toLowerCase() : null
	if (!person) return { name: stored.name, color: own ?? colorFromId(stored.by), removed: false }
	const color = own ?? (person.color && HEX.test(person.color) ? person.color.toLowerCase() : colorFromId(stored.by))
	return { name: person.name || stored.name, color, removed: person.removed }
}

/**
 * The relative luminance every worked-out colour has. White text on it, and the colour on a white page, contrast
 * about 5:1; the colour on Obsidian's dark background (#1e1e1e) about 3:1, the least a mark needs to be told apart.
 */
const LUMINANCE = 0.15
const SATURATION = 0.65

/**
 * @description A colour for an id that has none of its own: the same id always gives the same colour, on every
 *   device. The id picks the hue; the lightness is then chosen so every hue is equally readable on light and dark
 *   themes (a plain hue wheel at one lightness makes yellow faint on white and blue faint on black).
 * @param id - a person id, or a name for a `local` author
 * @returns `#rrggbb`
 */
export function colorFromId(id: string): string {
	const hue = fnv1a(id) % 360

	// Luminance rises with HSL lightness at a fixed hue and saturation, so halving finds the lightness that hits it.
	let low = 0
	let high = 1
	for (let i = 0; i < 24; i++) {
		const mid = (low + high) / 2
		if (luminance(hsl(hue, SATURATION, mid)) < LUMINANCE) low = mid
		else high = mid
	}

	return '#' + hsl(hue, SATURATION, (low + high) / 2).map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')
}

/** FNV-1a over the text's UTF-16 code units: a small, stable hash (not for security). */
function fnv1a(text: string): number {
	let hash = 0x811c9dc5
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i)
		hash = Math.imul(hash, 0x01000193) >>> 0
	}
	return hash
}

/** HSL (hue in degrees, the rest 0–1) to RGB channels, each 0–1. */
function hsl(hue: number, saturation: number, lightness: number): [number, number, number] {
	const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation
	const channel = (n: number) => {
		const k = (n + hue / 30) % 12
		return lightness - (chroma / 2) * Math.max(-1, Math.min(k - 3, 9 - k, 1))
	}
	return [channel(0), channel(8), channel(4)]
}

/** WCAG relative luminance of RGB channels, each 0–1. */
export function luminance([r, g, b]: readonly number[]): number {
	const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
	return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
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
