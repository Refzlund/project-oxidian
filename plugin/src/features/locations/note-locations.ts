import type { App, TFile } from 'obsidian'
import { keyInNote } from '../../shared/frontmatter'
import { addressOf, coordinatesKeyFor, parseCoordinates, type Place } from './geo'

/** A link to a note as a whole location value: `[[Work]]`, `[[Places/Office|Work]]`. */
export interface NoteLink {
	/** The note, as linked (without a heading or block). */
	target: string
	/** The text after `|`, if any. */
	display?: string
}

const wholeLink = /^\[\[([^\[\]|]+?)(?:\|([^\[\]]*))?\]\]$/

/**
 * The text of a location value: an address, or a link. `Location: [[Work]]` written without quotes is YAML
 * for a list holding a list (`[['Work']]`); that reads as the link `[[Work]]`.
 */
export function locationText(value: unknown): string | null {
	const text = addressOf(value)
	if (text) return text
	if (Array.isArray(value) && value.length === 1 && Array.isArray(value[0]) && value[0].length === 1) {
		const inner = addressOf(value[0][0])
		if (inner) return `[[${inner}]]`
	}
	return null
}

/** The note a location value links to, when the whole value is one `[[link]]`; null for an address. */
export function parseNoteLink(value: unknown): NoteLink | null {
	const text = locationText(value)
	const m = text ? wholeLink.exec(text) : null
	if (!m) return null
	const target = m[1].split('#')[0].trim()
	if (!target) return null
	const display = m[2]?.trim()
	return display ? { target, display } : { target }
}

/** The note name typed after `[[` (`[[Wor` → `Wor`), or null when the text doesn't start a link. */
export function linkQuery(text: string): string | null {
	const trimmed = text.trimStart()
	if (!trimmed.startsWith('[[')) return null
	return trimmed.slice(2).replace(/\]\]\s*$/, '').split('|')[0]
}

/** A typed `[[Work` is saved as the link `[[Work]]`; anything else (`[[`, `[[Work]`) as typed. */
export function closeLink(text: string): string {
	const name = linkQuery(text)
	if (name === null || text.endsWith(']') || !name.trim()) return text
	return `${text}]]`
}

/** The text a location field shows for a link: its display text, or the linked note's name. */
export const linkLabel = (link: NoteLink) => link.display ?? link.target.split('/').pop()!.replace(/\.md$/i, '')

/** The note's aliases (`aliases`, `alias`, in any case; a list, or text separated by commas), like Obsidian. */
export function aliasesOf(frontmatter: Record<string, unknown> | undefined): string[] {
	if (!frontmatter) return []
	const found: string[] = []
	for (const [key, value] of Object.entries(frontmatter)) {
		if (!/^alias(es)?$/i.test(key)) continue
		const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
		for (const item of items) {
			if (typeof item === 'string' || typeof item === 'number') {
				const alias = String(item).trim()
				if (alias && !found.includes(alias)) found.push(alias)
			}
		}
	}
	return found
}

/** A note that has a location, offered where a location can be filled in. */
export interface NoteLocationCandidate {
	path: string
	basename: string
	aliases: string[]
	/** Its address. */
	address: string
}

/** A note offered in the suggestions under a location field; picking it saves `link`. */
export interface NoteLocationSuggestion {
	kind: 'note'
	path: string
	/** The name it's offered under: the note's name, or one of its aliases. */
	title: string
	/** The address it resolves to. */
	address: string
	/** The alias it was found by, if not its name. */
	alias?: string
}

/**
 * The names (note names and aliases) of `candidates` that contain `query`, ignoring case: names that are
 * the query come first, then names starting with it, then the rest, each alphabetically.
 */
export function matchNoteLocations(
	candidates: readonly NoteLocationCandidate[],
	query: string,
	limit = 50
): NoteLocationSuggestion[] {
	const wanted = query.trim().toLowerCase()
	const scored: { rank: number; suggestion: NoteLocationSuggestion }[] = []
	for (const note of candidates) {
		const names = [note.basename, ...note.aliases.filter((a) => a.toLowerCase() !== note.basename.toLowerCase())]
		names.forEach((name, i) => {
			const lower = name.toLowerCase()
			const at = lower.indexOf(wanted)
			if (at === -1) return
			const rank = lower === wanted ? 0 : at === 0 ? 1 : 2
			const suggestion: NoteLocationSuggestion = { kind: 'note', path: note.path, title: name, address: note.address }
			if (i > 0) suggestion.alias = name
			scored.push({ rank, suggestion })
		})
	}
	scored.sort((a, b) => a.rank - b.rank || a.suggestion.title.localeCompare(b.suggestion.title))
	return scored.slice(0, limit).map((s) => s.suggestion)
}

/** The text saved for a picked note: `[[linktext]]`, or `[[linktext|Alias]]` when it was found by an alias. */
export const noteLinkText = (linktext: string, alias?: string) => (alias ? `[[${linktext}|${alias}]]` : `[[${linktext}]]`)

/** Where a location value that links to a note leads. */
export interface ResolvedNoteLocation {
	/** The note whose address it is (at the end of any chain of links). */
	file: TFile
	place: Place
}

/** How many notes a chain of location links may pass through (`[[Meeting room]]` → `[[Work]]` → address). */
const maxHops = 5

/**
 * Location values that link to other notes: `Location: [[Work]]` uses the Location of the note "Work".
 * A link is found like Obsidian finds it, or else by a note's alias (`Alias: Work`), among notes that have
 * a location.
 */
export class NoteLocations {
	constructor(
		private readonly app: App,
		/** The location properties, in order of preference (the configured one first). */
		private readonly properties: () => readonly string[]
	) {}

	/** The note's first location property that has a value, and the value (an address or a link). */
	valueIn(frontmatter: Record<string, unknown> | undefined): { key: string; value: string } | null {
		if (!frontmatter) return null
		for (const property of this.properties()) {
			const key = keyInNote(frontmatter, property)
			const value = locationText(frontmatter[key])
			if (value) return { key, value }
		}
		return null
	}

	/** Where the value in `property` of the note at `notePath` leads: the address itself, or a linked note's. */
	placeOf(value: string, notePath: string, property: string | undefined): Place | null {
		const link = parseNoteLink(value)
		if (link) return this.resolveLink(link, notePath)?.place ?? null
		if (!property) return { address: value }
		const note = this.app.vault.getFileByPath(notePath)
		const fm = note ? this.app.metadataCache.getFileCache(note)?.frontmatter : undefined
		if (!fm) return { address: value }
		const coordinatesKey = keyInNote(fm, coordinatesKeyFor(keyInNote(fm, property)))
		return { address: value, coordinates: parseCoordinates(fm[coordinatesKey], value) ?? undefined }
	}

	/** The note and place a location value links to, or null when it isn't a link to a note with a location. */
	resolve(value: unknown, sourcePath: string): ResolvedNoteLocation | null {
		const link = parseNoteLink(value)
		return link ? this.resolveLink(link, sourcePath) : null
	}

	/** The note a link points to (by name, or by alias among notes with a location), if it's a note. */
	noteFor(link: NoteLink, sourcePath: string): TFile | null {
		const file = this.app.metadataCache.getFirstLinkpathDest(link.target, sourcePath)
		if (file) return file.extension === 'md' ? file : null
		const wanted = link.target.toLowerCase()
		for (const note of this.app.vault.getMarkdownFiles()) {
			const fm = this.app.metadataCache.getFileCache(note)?.frontmatter
			if (this.valueIn(fm) && aliasesOf(fm).some((a) => a.toLowerCase() === wanted)) return note
		}
		return null
	}

	private resolveLink(link: NoteLink, sourcePath: string, seen = new Set<string>([sourcePath])): ResolvedNoteLocation | null {
		const file = this.noteFor(link, sourcePath)
		if (!file || seen.has(file.path) || seen.size > maxHops) return null
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter
		const found = this.valueIn(fm)
		if (!fm || !found) return null
		const next = parseNoteLink(found.value)
		if (next) return this.resolveLink(next, file.path, new Set([...seen, file.path]))
		const coordinatesKey = keyInNote(fm, coordinatesKeyFor(found.key))
		return {
			file,
			place: { address: found.value, coordinates: parseCoordinates(fm[coordinatesKey], found.value) ?? undefined }
		}
	}

	/**
	 * Every note whose location is an address (other than `excludePath`). Notes whose location links to
	 * another note (meetings at `[[Work]]`) aren't offered, so the places aren't buried under them; links
	 * written to such notes still lead on to the address.
	 */
	candidates(excludePath?: string): NoteLocationCandidate[] {
		const result: NoteLocationCandidate[] = []
		for (const file of this.app.vault.getMarkdownFiles()) {
			if (file.path === excludePath) continue
			const fm = this.app.metadataCache.getFileCache(file)?.frontmatter
			const found = this.valueIn(fm)
			if (!found || parseNoteLink(found.value)) continue
			result.push({ path: file.path, basename: file.basename, aliases: aliasesOf(fm), address: found.value })
		}
		return result
	}

	/** The notes with a location whose name or alias contains `query`, for the suggestions. */
	suggest(query: string, sourcePath: string): NoteLocationSuggestion[] {
		return matchNoteLocations(this.candidates(sourcePath), query)
	}

	/** The text to save for a picked note, linked from the note at `sourcePath`. */
	linkTo(suggestion: NoteLocationSuggestion, sourcePath: string): string | null {
		const file = this.app.vault.getFileByPath(suggestion.path)
		if (!file) return null
		return noteLinkText(this.app.metadataCache.fileToLinktext(file, sourcePath, true), suggestion.alias)
	}
}
