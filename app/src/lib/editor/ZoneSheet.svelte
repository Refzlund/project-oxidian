<!--
	@component
	The Time zone choice for a timed event: "None (floating)" first, then every zone this phone knows,
	narrowed by a search ("new york" finds America/New_York). A floating event happens at its times
	wherever you are; a zoned one at that moment everywhere (a flight, a call). As on the desktop, picking
	a zone keeps the form's clock times: they are read in the new zone.
-->
<script lang="ts">
	import Field from '../components/Field.svelte'
	import Row from '../components/Row.svelte'
	import Sheet from '../components/Sheet.svelte'

	interface Props {
		open: boolean
		/** The zone chosen now; null for floating. */
		current: string | null
		/** The phone's own zone, offered near the top. */
		phoneZone: string
		onpick: (zone: string | null) => void
		onclose: () => void
	}

	let { open, current, phoneZone, onpick, onclose }: Props = $props()
	let query = $state('')

	// → GOTCHA: `supportedValuesOf` is missing from WebViews older than Chrome 99; the phone's own zone
	//   (and the event's) are offered then, so the field still works.
	const ALL: readonly string[] = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []

	$effect(() => {
		if (open) query = ''
	})

	const zones = $derived.by(() => {
		// Spaces and underscores read alike: "new york" finds America/New_York.
		const words = query.trim().toLowerCase().replace(/[\s_]+/g, ' ')
		const known = [...new Set([phoneZone, ...(current ? [current] : []), ...ALL])]
		return words ? known.filter((zone) => zone.toLowerCase().replace(/_/g, ' ').includes(words)) : known
	})
</script>

<Sheet {open} title="Time zone" {onclose}>
	<div class="search">
		<Field label="Search time zones" bare type="search" bind:value={query} placeholder="Search, such as New York" autocomplete="off" enterkeyhint="search" />
	</div>
	<div role="list">
		{#if !query.trim()}
			<div role="listitem"><Row icon={current === null ? 'check' : undefined} label="None (floating)" detail="Local, wherever you are" onclick={() => onpick(null)} /></div>
		{/if}
		{#each zones as zone (zone)}
			<div role="listitem">
				<Row icon={zone === current ? 'check' : undefined} label={zone.replace(/_/g, ' ')} detail={zone === phoneZone ? 'This phone’s time zone' : null} onclick={() => onpick(zone)} />
			</div>
		{:else}
			<p class="empty">No time zone matches “{query.trim()}”.</p>
		{/each}
	</div>
</Sheet>

<style>
	.search {
		padding: 0 16px 8px;
	}
	.empty {
		margin: 8px 16px 16px;
		color: var(--muted);
	}
</style>
