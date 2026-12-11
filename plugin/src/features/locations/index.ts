import type { EditorView } from '@codemirror/view'
import { MarkdownView, Notice, setIcon, type App, type WorkspaceLeaf } from 'obsidian'
import { hibernateAttr } from '../variables/hibernate'
import { refreshVariables } from '../variables/live-preview'
import type OxidianPlugin from '../../main'
import type { MapTarget } from '../../settings/settings'
import {
	assignPropertyType,
	onPropertyTypesChanged,
	propertiesOfType,
	redrawPropertiesOfType,
	registerPropertyWidget
} from '../../shared/property-types'
import { registerHiddenRows } from '../image-properties/hidden-style-rows'
import { applySize, resizable } from '../image-properties/resize'
import { interactiveClass, keepRenderedAttr } from '../variables/render'
import type { RenderInfo, VariablesService } from '../variables/service'
import {
	coordinatesKeyFor,
	displayAddress,
	embedUrl,
	locationWidgetType,
	mapOptions,
	mapsLink,
	type Place
} from './geo'
import { MapView, mapViewType, type MapViewState } from './map-view'
import { locationText, NoteLocations } from './note-locations'
import { createLocationWidget } from './property-widget'
import { PlaceSearch } from './search'

export const mapClass = 'oxidian-map'
export const locationLinkClass = 'oxidian-location-link'

export function registerLocations(plugin: OxidianPlugin, variables: VariablesService): LocationServices {
	const { app } = plugin
	const settings = () => plugin.settings.data.locations

	plugin.registerView(mapViewType, (leaf) => new MapView(leaf))
	const openPlace = (place: Place) => void openMap(app, place, settings().openIn)

	const places = new PlaceSearch({
		apiKey: () => googleApiKey(app, settings().googleApiKeySecret),
		danish: () => settings().danishAddresses
	})

	const locationProperties = () => [settings().locationProperty, ...propertiesOfType(app, locationWidgetType)]
	const isLocationProperty = (name: string | undefined) => {
		const property = name?.trim().toLowerCase()
		return !!property && locationProperties().some((p) => p.trim().toLowerCase() === property)
	}

	const notes = new NoteLocations(app, locationProperties)

	// The "Location" property type, and the location property uses it unless the user chose another type.
	const removeWidget = registerPropertyWidget(app, createLocationWidget(plugin, places, notes, openPlace))
	if (removeWidget) {
		plugin.register(() => {
			removeWidget()
			redrawPropertiesOfType(app, locationWidgetType)
		})
		const assignType = () => {
			if (settings().enabled) {
				assignPropertyType(plugin, settings().locationProperty, locationWidgetType, plugin.settings.typesSetOnce)
			}
		}
		assignType()
		plugin.settings.onClose(assignType)
		// A picked place's coordinates are kept next to the address, but only the address is shown.
		registerHiddenRows(plugin, 'oxidian-hidden-coordinates-properties', locationWidgetType, () =>
			settings().enabled
				? locationProperties().map((p): [string, string] => [p, coordinatesKeyFor(p)])
				: []
		)
	}

	/**
	 * The place a value shows, with the coordinates saved next to it when they were picked for this address.
	 * A `[[link]]` to a note with a location shows that note's place; a link to anything else, null.
	 */
	const placeFor = (address: string, info: Pick<RenderInfo, 'notePath' | 'property'>): Place | null =>
		notes.placeOf(address, info.notePath, info.property)

	// {{Location}} shows the address as a link to Google Maps; {{Location|}} (any `|`) shows a map. Any other
	// value shows a map with `|map` ({{$home|map}}, {{Office:Address|map|400x300}}).
	variables.addRenderer((value, info) => {
		if (!settings().enabled) return null
		const address = locationText(value)
		if (!address) return null
		const options = mapOptions(info.options ?? [])
		const location = isLocationProperty(info.property)
		if (!location && !options.map) return null
		const place = placeFor(address, info)
		if (!place) return null
		if (!info.options) return locationLink(place, openPlace)
		const url = embedUrl(place, options.zoom ?? settings().zoom)
		const el = mapEmbed(place, url, openPlace)
		if (options.size) applySize(el, options.size)
		else el.style.height = `${settings().mapHeight}px`
		// Live Preview keeps a map that would look the same instead of loading it again (and losing where
		// it was moved to) whenever anything in the vault changes.
		el.setAttribute(keepRenderedAttr, `${url}|${el.getAttribute('style')}`)
		return info.onResize ? resizable(el, info.onResize) : el
	})

	// A property's type decides whether its value is a location (settings changes redraw everything already).
	onPropertyTypesChanged(plugin, () => {
		variables.invalidate()
		refreshViews(app)
	})

	plugin.addCommand({
		id: 'show-location-on-map',
		name: "Show this note's location on Google Maps",
		checkCallback: (checking) => {
			const file = app.workspace.getActiveFile()
			const fm = file ? app.metadataCache.getFileCache(file)?.frontmatter : undefined
			const found = notes.valueIn(fm)
			const place = file && found ? placeFor(found.value, { notePath: file.path, property: found.key }) : null
			if (!settings().enabled || !place) return false
			if (!checking) openPlace(place)
			return true
		}
	})

	plugin.addCommand({
		id: 'insert-location-map',
		name: "Insert a map of this note's location",
		editorCheckCallback: (checking, editor) => {
			if (!settings().enabled) return false
			if (!checking) editor.replaceSelection(`{{${settings().locationProperty.trim() || 'Location'}|}}`)
			return true
		}
	})

	plugin.addCommand({
		id: 'open-google-maps',
		name: 'Open Google Maps',
		callback: () => {
			const open = app.workspace.getLeavesOfType(mapViewType)[0]
			if (settings().openIn === 'browser') window.open('https://www.google.com/maps')
			else if (open) void app.workspace.revealLeaf(open)
			// An empty map pane shows Google Maps itself.
			else void openMap(app, { address: '' }, settings().openIn)
		}
	})

	return { places, notes, openPlace }
}

/** What other features reuse of the Location property (the calendar's event editor). */
export interface LocationServices {
	places: PlaceSearch
	notes: NoteLocations
	/** Opens a place where the settings say (the map pane, the sidebar or the browser). */
	openPlace: (place: Place) => void
}

/** The API key saved in Obsidian's keychain under `secretName`, or null (then OpenStreetMap is searched). */
function googleApiKey(app: App, secretName: string): string | null {
	if (!secretName.trim()) return null
	try {
		// Obsidian 1.11.4+; older versions have no keychain (then OpenStreetMap is searched).
		return (app.secretStorage as typeof app.secretStorage | undefined)?.getSecret(secretName.trim())?.trim() || null
	} catch {
		return null
	}
}

/** An address that opens Google Maps when clicked. */
function locationLink(place: Place, open: (place: Place) => void): HTMLElement {
	const link = createEl('a', {
		cls: [locationLinkClass, interactiveClass],
		href: mapsLink(place),
		attr: { 'aria-label': 'Open in Google Maps', 'data-tooltip-position': 'top', target: '_blank', rel: 'noopener' }
	})
	setIcon(link.createSpan({ cls: `${locationLinkClass}-icon` }), 'lucide-map-pin')
	link.createSpan({ text: displayAddress(place.address) })
	link.addEventListener('click', (event) => {
		event.preventDefault()
		event.stopPropagation()
		open(place)
	})
	return link
}

/** A Google map of the place, with a button to open it larger. */
function mapEmbed(place: Place, url: string, open: (place: Place) => void): HTMLElement {
	const el = createSpan({ cls: mapClass })
	el.createEl('iframe', {
		attr: {
			src: url,
			title: `Map of ${displayAddress(place.address)}`,
			loading: 'lazy',
			referrerpolicy: 'no-referrer-when-downgrade',
			allowfullscreen: '',
			// Kept loaded while scrolled out of view in Live Preview, instead of loading again.
			[hibernateAttr]: url
		}
	})
	const button = el.createEl('button', {
		cls: [`${mapClass}-open`, 'clickable-icon', interactiveClass],
		attr: { 'aria-label': 'Open in Google Maps' }
	})
	setIcon(button, 'lucide-maximize-2')
	button.addEventListener('click', (event) => {
		event.preventDefault()
		event.stopPropagation()
		open(place)
	})
	return el
}

/** Shows the place in Google Maps: a map pane beside the note, in the right sidebar, or the browser. */
async function openMap(app: App, place: Place, target: MapTarget) {
	if (target === 'browser') {
		if (place.address) window.open(mapsLink(place))
		return
	}
	let leaf: WorkspaceLeaf | null = app.workspace.getLeavesOfType(mapViewType)[0] ?? null
	if (!leaf) leaf = target === 'sidebar' ? app.workspace.getRightLeaf(false) : app.workspace.getLeaf('split', 'vertical')
	if (!leaf) {
		new Notice('Could not open a pane for the map.')
		return
	}
	const state: MapViewState = { address: place.address, lat: place.coordinates?.lat, lng: place.coordinates?.lng }
	await leaf.setViewState({ type: mapViewType, active: true, state })
	await app.workspace.revealLeaf(leaf)
}

/** Redraws references in open notes. */
function refreshViews(app: App) {
	for (const leaf of app.workspace.getLeavesOfType('markdown')) {
		const view = leaf.view
		if (!(view instanceof MarkdownView)) continue
		;(view.editor as unknown as { cm?: EditorView }).cm?.dispatch({ effects: refreshVariables.of(null) })
		if (view.getMode() === 'preview') view.previewMode.rerender(true)
	}
}
