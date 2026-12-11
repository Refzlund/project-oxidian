<!--
	@component
	The event's location: type an address, press Enter (or the search button) to look it up on
	OpenStreetMap, and pick a result to save its coordinates too (`Location Coordinates`, with
	the plugin's address fingerprint). Typing after picking drops the coordinates, so a map never
	shows the old place under a new address.
-->
<script lang="ts">
	import { formatCoordinates, searchPlaces, type PlaceSuggestion } from '../geo/places'
	import Icon from './Icon.svelte'
	import IconButton from './IconButton.svelte'

	interface Props {
		location: string
		coordinates: string | null
	}

	let { location = $bindable(), coordinates = $bindable() }: Props = $props()
	let results = $state<PlaceSuggestion[] | null>(null)
	let searching = $state(false)
	let error = $state<string | null>(null)

	async function search() {
		const query = location.trim()
		if (!query || searching) return
		searching = true
		error = null
		try {
			results = await searchPlaces(query)
		} catch (e) {
			// REPORT: shown under the field; the typed address can still be saved as it is.
			console.error('[oxidian-companion] place search failed', e)
			error = 'The place search didn’t answer. The address is saved as typed.'
			results = null
		} finally {
			searching = false
		}
	}

	function pick(place: PlaceSuggestion) {
		location = place.address
		coordinates = place.coordinates ? formatCoordinates(place.coordinates, place.address) : null
		results = null
	}
</script>

<div class="location">
	<div class="line">
		<span class="lead" aria-hidden="true"><Icon name="pin" /></span>
		<input
			type="text"
			placeholder="Location"
			aria-label="Location"
			enterkeyhint="search"
			value={location}
			oninput={(e) => {
				location = e.currentTarget.value
				coordinates = null
				results = null
			}}
			onkeydown={(e) => {
				if (e.key === 'Enter') {
					e.preventDefault()
					void search()
				}
			}}
		/>
		{#if coordinates}<span class="pinned" title="Place found on the map">On the map</span>{/if}
		{#if location.trim()}<IconButton icon="search" label="Find this place" onclick={() => void search()} disabled={searching} />{/if}
	</div>
	{#if searching}<p class="note">Searching OpenStreetMap…</p>{/if}
	{#if error}<p class="note error">{error}</p>{/if}
	{#if results}
		<ul class="results" aria-label="Places found">
			{#each results as place, i (i)}
				<li>
					<button type="button" onclick={() => pick(place)}>
						<strong>{place.title}</strong>
						{#if place.detail}<span>{place.detail}</span>{/if}
					</button>
				</li>
			{:else}
				<li class="note">No places found. The address is saved as typed.</li>
			{/each}
			<li class="credit">Search by OpenStreetMap (Nominatim)</li>
		</ul>
	{/if}
</div>

<style>
	.line {
		display: flex;
		align-items: center;
		gap: 16px;
		min-height: 56px;
		padding: 0 4px 0 16px;
	}
	.lead {
		color: var(--muted);
		display: grid;
	}
	input {
		flex: 1;
		min-width: 0;
		min-height: 44px;
		border: none;
		background: transparent;
		font-size: 17px;
		outline: none;
	}
	input::placeholder {
		color: var(--faint);
	}
	.pinned {
		font-size: 12px;
		padding: 2px 8px;
		border-radius: 999px;
		background: var(--primary-container);
		color: var(--on-primary-container);
		white-space: nowrap;
	}
	.note {
		margin: 0 16px 8px 56px;
		font-size: 14px;
		color: var(--muted);
		list-style: none;
	}
	.error {
		color: var(--danger);
	}
	.results {
		margin: 0 8px 8px 48px;
		padding: 4px 0;
		list-style: none;
		border-radius: var(--radius-m);
		background: var(--surface-2);
	}
	.results button {
		display: flex;
		flex-direction: column;
		width: 100%;
		padding: 10px 14px;
		border: none;
		background: transparent;
		text-align: left;
		cursor: pointer;
	}
	.results button:active {
		background: var(--surface-3);
	}
	.results span {
		font-size: 13px;
		color: var(--muted);
	}
	.credit {
		padding: 6px 14px;
		font-size: 11px;
		color: var(--faint);
	}
</style>
