import { Keymap, Notice } from 'obsidian'
import type OxidianPlugin from '../../main'
import { mountPropertyEditor } from '../../shared/property-editors'
import { keyInNote, noteOf } from '../../shared/property-note'
import type { PropertyWidget } from '../../shared/property-types'
import { coordinatesKeyFor, formatCoordinates, locationWidgetType, parseCoordinates, type Place } from './geo'
import LocationPropertyEditor, { type LocationEditorHandle } from './LocationPropertyEditor.svelte'
import { parseNoteLink, type NoteLocations, type NoteLocationSuggestion } from './note-locations'
import type { PlaceSearch, PlaceSuggestion } from './search'

/**
 * The "Location" property type: a text field that searches for addresses as you type (Google, or
 * OpenStreetMap without an API key) and a button that opens the address in Google Maps. The address is
 * saved as text; a picked place's coordinates go in a hidden `<Name> Coordinates` property. Typing `[[`
 * lists notes that have a location; picking one saves a link to it, and its location is used.
 */
export function createLocationWidget(
	plugin: OxidianPlugin,
	places: PlaceSearch,
	notes: NoteLocations,
	openPlace: (place: Place) => void
): PropertyWidget {
	const { app } = plugin
	return {
		type: locationWidgetType,
		name: () => 'Location',
		icon: 'lucide-map-pin',
		validate: (value) =>
			value === null ||
			value === undefined ||
			typeof value === 'string' ||
			typeof value === 'number' ||
			// `Location: [[Work]]` without quotes (YAML reads a list in a list).
			!!parseNoteLink(value),
		render(containerEl, value, context) {
			const handle: Partial<LocationEditorHandle> = {}

			// A typed address goes through Obsidian like any text. Coordinates saved for an earlier address
			// stop applying by themselves (they carry the address's fingerprint).
			const onchange = (address: string | null) => context.onChange(address)

			const onpick = async (suggestion: PlaceSuggestion): Promise<string | null> => {
				// The note is taken now: Obsidian may reuse this row for another note while Google answers.
				const note = noteOf(app, containerEl)
				let place: Place
				try {
					place = await places.pick(suggestion)
				} catch (error) {
					new Notice(`Could not use this place: ${error instanceof Error ? error.message : String(error)}`)
					return null
				}
				// Without a note (Bases cells, filters) only the address can be saved.
				if (!note) {
					context.onChange(place.address)
					return place.address
				}
				await app.fileManager.processFrontMatter(note, (fm: Record<string, unknown>) => {
					const key = keyInNote(fm, context.key)
					fm[key] = place.address
					const coordinatesKey = keyInNote(fm, coordinatesKeyFor(key))
					if (place.coordinates) fm[coordinatesKey] = formatCoordinates(place.coordinates, place.address)
					else delete fm[coordinatesKey]
				})
				// The row may show another note by now.
				return noteOf(app, containerEl) === note ? place.address : null
			}

			/** Links are resolved from the note the row shows now (or the one it was drawn for). */
			const sourcePath = () => noteOf(app, containerEl)?.path ?? context.sourcePath ?? ''

			const onpicknote = async (suggestion: NoteLocationSuggestion): Promise<string | null> => {
				const note = noteOf(app, containerEl)
				const link = notes.linkTo(suggestion, note?.path ?? context.sourcePath ?? '')
				if (!link) return null
				if (!note) {
					context.onChange(link)
					return link
				}
				// The linked note's place is used; coordinates picked for an earlier address go.
				await app.fileManager.processFrontMatter(note, (fm: Record<string, unknown>) => {
					const key = keyInNote(fm, context.key)
					fm[key] = link
					delete fm[keyInNote(fm, coordinatesKeyFor(key))]
				})
				return noteOf(app, containerEl) === note ? link : null
			}

			const open = (address: string) => {
				const link = parseNoteLink(address)
				if (link) {
					const resolved = notes.resolve(address, sourcePath())
					if (resolved) openPlace(resolved.place)
					else new Notice(`No note "${link.target}" with a location.`)
					return
				}
				const note = noteOf(app, containerEl)
				const fm = note ? app.metadataCache.getFileCache(note)?.frontmatter : undefined
				let coordinates
				if (fm) coordinates = parseCoordinates(fm[keyInNote(fm, coordinatesKeyFor(keyInNote(fm, context.key)))], address) ?? undefined
				openPlace({ address, coordinates })
			}

			const opennote = (text: string, event: MouseEvent) => {
				const link = parseNoteLink(text)
				if (!link) return
				const file = notes.noteFor(link, sourcePath())
				if (file) void app.workspace.getLeaf(Keymap.isModEvent(event)).openFile(file)
				else new Notice(`No note "${link.target}".`)
			}

			mountPropertyEditor(containerEl, LocationPropertyEditor, {
				app,
				value,
				places,
				onchange,
				onpick,
				notes: (query: string) => notes.suggest(query, sourcePath()),
				onpicknote,
				linked: (text: string) => {
					const link = parseNoteLink(text)
					const resolved = link && notes.resolve(text, sourcePath())
					// The note linked to (not the end of a chain of links): the one the icon opens.
					const note = resolved && notes.noteFor(link, sourcePath())
					return resolved && note ? { note: note.basename, address: resolved.place.address } : null
				},
				onnoteschanged: (callback: () => void) => {
					const ref = app.metadataCache.on('changed', callback)
					return () => app.metadataCache.offref(ref)
				},
				open,
				opennote,
				onblur: () => context.blur(),
				handle
			})
			return {
				type: locationWidgetType,
				focus: (mode) => {
					if (handle.focus) return handle.focus(mode)
					containerEl.querySelector<HTMLInputElement>('input[type="text"]')?.focus()
				},
				setValue: (next: unknown) => handle.setValue?.(next)
			}
		}
	}
}
