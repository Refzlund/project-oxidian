/*
	──────────────────────────────
	   An event's place on a map
	──────────────────────────────
	The event preview's location line and its "Show on map" link, reusing the Locations feature: the
	same location property, the same coordinates kept beside the address, links to place notes, and
	the same Map pane (or the browser, per the Locations setting "Open in").

	→ The Map pane is opened the way `features/locations` opens it (a `oxidian-map` leaf with the
	  place in its state); that feature's own `openMap` isn't exported, so this mirrors its few lines.
	→ When the Locations feature is turned off, the preview shows the address without a map link.
*/

import { Notice, type App, type Plugin, type TFile, type WorkspaceLeaf } from 'obsidian'
import type OxidianPlugin from '../../../main'
import type { MapTarget } from '../../../settings/settings'
import { displayAddress, mapsLink, type Place } from '../../locations/geo'
import { mapViewType, type MapViewState } from '../../locations/map-view'
import { NoteLocations } from '../../locations/note-locations'

/** An event's location as the preview shows it. */
export interface EventPlace {
	/** The address as shown (areas trimmed), or the linked note's name. */
	label: string
	/** Where it is, for the map; null when the Locations feature is off. */
	place: Place | null
}

/** The Locations feature's settings the calendar reads, when the plugin has them. */
function locationSettings(plugin: Plugin): { enabled: boolean; property: string; openIn: MapTarget } {
	const data = (plugin as Partial<OxidianPlugin>).settings?.data?.locations
	return { enabled: data?.enabled ?? false, property: data?.locationProperty?.trim() || 'Location', openIn: data?.openIn ?? 'split' }
}

/**
 * @description Finds an event note's location: the property the calendar read it from, else its location
 * property (the Locations setting's, else `Location`), following a `[[link]]` to a place note.
 * @param plugin - the plugin, for the Locations settings
 * @param file - the event note
 * @param calendarKey - the note's own key for the calendar's Location field (`Place`, from the property
 *   lists), when it has one; its coordinates are read beside it (`Place Coordinates`)
 * @returns the place, or null when the note has no location
 */
export function placeOfEvent(plugin: Plugin, file: TFile, calendarKey?: string): EventPlace | null {
	const settings = locationSettings(plugin)
	const properties = [...new Set([...(calendarKey ? [calendarKey] : []), settings.property, 'Location'])]
	const notes = new NoteLocations(plugin.app, () => properties)
	const found = notes.valueIn(plugin.app.metadataCache.getFileCache(file)?.frontmatter)
	if (!found) return null
	const place = notes.placeOf(found.value, file.path, found.key)
	const label = place?.address ? displayAddress(place.address) : found.value.replace(/^\[\[|\]\]$/g, '')
	return { label, place: settings.enabled ? place : null }
}

/**
 * @description Shows a place: in the Map pane (beside the note or in the sidebar) or in the browser,
 * as the Locations setting "Open in" says.
 */
export async function showOnMap(plugin: Plugin, place: Place): Promise<void> {
	const { app } = plugin
	const target = locationSettings(plugin).openIn
	if (target === 'browser') {
		window.open(mapsLink(place))
		return
	}
	const leaf = mapLeaf(app, target)
	if (!leaf) {
		new Notice('Could not open a pane for the map.')
		return
	}
	const state: MapViewState = { address: place.address, lat: place.coordinates?.lat, lng: place.coordinates?.lng }
	await leaf.setViewState({ type: mapViewType, active: true, state })
	await app.workspace.revealLeaf(leaf)
}

/** The open Map pane, or a new one where the setting puts it. */
function mapLeaf(app: App, target: MapTarget): WorkspaceLeaf | null {
	const open = app.workspace.getLeavesOfType(mapViewType)[0]
	if (open) return open
	return target === 'sidebar' ? app.workspace.getRightLeaf(false) : app.workspace.getLeaf('split', 'vertical')
}
