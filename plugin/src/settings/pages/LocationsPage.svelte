<script lang="ts">
	import Dropdown from '../../ui/Dropdown.svelte'
	import SettingItem from '../../ui/SettingItem.svelte'
	import Slider from '../../ui/Slider.svelte'
	import TextInput from '../../ui/TextInput.svelte'
	import Toggle from '../../ui/Toggle.svelte'
	import { SecretComponent, type App } from 'obsidian'
	import type { LocationsSettings, MapTarget } from '../settings'
	import type { SettingsStore } from '../settings-store.svelte'

	/** The Locations page: the address property, address search and maps in notes. */
	interface Props {
		app: App
		settings: SettingsStore
	}

	let { app, settings }: Props = $props()

	const locations = $derived(settings.data.locations)

	function setLocations<K extends keyof LocationsSettings>(key: K, value: LocationsSettings[K]) {
		settings.data.locations[key] = value
		settings.changed()
	}

	const mapTargetOptions: { value: MapTarget; label: string }[] = [
		{ value: 'split', label: 'Pane beside the note' },
		{ value: 'sidebar', label: 'Right sidebar' },
		{ value: 'browser', label: 'Browser or Maps app' }
	]

	/** Obsidian's keychain picker: the key itself stays on this device, only its name is saved. */
	const secretPicker = (el: HTMLElement) => {
		const component = new SecretComponent(app, el)
		component.setValue(settings.data.locations.googleApiKeySecret)
		component.onChange((name) => setLocations('googleApiKeySecret', name ?? ''))
	}
</script>

<SettingItem name="Locations" heading>
	<Toggle label="Enable locations" checked={locations.enabled} onchange={(v) => setLocations('enabled', v)} />
</SettingItem>

{#if locations.enabled}
	<SettingItem
		name="Location property"
		description={'The property that holds a note\'s address. It gets the Location type: search for an address and pick it. {{Location}} shows the address as a link to Google Maps, {{Location|}} shows a map.'}
	>
		<TextInput
			label="Location property"
			placeholder="Location"
			value={locations.locationProperty}
			onchange={(v) => setLocations('locationProperty', v)}
		/>
	</SettingItem>

	<SettingItem
		name="Google Maps API key"
		description="Optional. With a Google Maps Platform key (Places API (New) enabled), address search uses Google. Without one it uses OpenStreetMap. The key stays in this device's keychain and isn't synced. Maps and links never need a key."
	>
		<div {@attach secretPicker}></div>
	</SettingItem>

	<SettingItem
		name="Danish addresses"
		description="For Denmark: search the Danish address register (Danmarks Adresseregister, through Adressevælgeren, the successor of DAWA), with floors and doors. Searches are then taken as Danish unless they end with another country, such as 'Streetname 13, Poland'."
	>
		<Toggle
			label="Danish addresses"
			checked={locations.danishAddresses}
			onchange={(v) => setLocations('danishAddresses', v)}
		/>
	</SettingItem>

	<SettingItem name="Open maps in" description="Where clicking an address, or a map's open button, shows Google Maps.">
		<Dropdown
			label="Open maps in"
			options={mapTargetOptions}
			value={locations.openIn}
			onchange={(v) => setLocations('openIn', v)}
		/>
	</SettingItem>

	<SettingItem name="Map height" description={'Height of a map in a note without a size, such as {{Location|}}. Add a size to set your own: {{Location|400x300}}.'}>
		<Slider
			label="Map height"
			min={150}
			max={800}
			step={10}
			value={locations.mapHeight}
			format={(v) => `${v} px`}
			onchange={(v) => setLocations('mapHeight', v)}
		/>
	</SettingItem>

	<SettingItem name="Map zoom" description={'How close maps in notes start, from 1 (the world) to 21 (a building). One map can set its own: {{Location|z12}}.'}>
		<Slider label="Map zoom" min={1} max={21} step={1} value={locations.zoom} onchange={(v) => setLocations('zoom', v)} />
	</SettingItem>
{/if}
