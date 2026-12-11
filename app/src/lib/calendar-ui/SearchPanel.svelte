<!--
	@component
	Search over event titles and locations (every word must match). Each result opens at its next
	occurrence (or its last one, when it's all in the past).
-->
<script lang="ts">
	import { parts } from '@oxidian/calendar'
	import { nextOccurrence, type Placed } from '../calendar/entries'
	import { dayText } from '../calendar/format'
	import IconButton from '../components/IconButton.svelte'
	import { app } from '../state.svelte'
	import EventRow from './EventRow.svelte'

	interface Props {
		onclose: () => void
	}

	let { onclose }: Props = $props()
	let query = $state('')
	let input = $state<HTMLInputElement>()

	$effect(() => input?.focus())

	const results = $derived.by((): Placed[] => {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean)
		if (!words.length) return []
		const out: Placed[] = []
		for (const entry of app.entries) {
			if (entry.event.ink) continue
			const haystack = `${entry.event.title} ${entry.name} ${entry.event.location ?? ''} ${entry.item.linkedLocation?.address ?? ''}`.toLowerCase()
			if (!words.every((w) => haystack.includes(w))) continue
			const occ = nextOccurrence(entry.event, app.today, app.zone)
			if (occ) out.push({ entry, occ })
		}
		// Upcoming first, soonest first; then past ones, most recent first.
		return out.sort((a, b) => {
			const aFuture = a.occ.end >= app.today
			const bFuture = b.occ.end >= app.today
			if (aFuture !== bFuture) return aFuture ? -1 : 1
			return aFuture ? a.occ.start.localeCompare(b.occ.start) : b.occ.start.localeCompare(a.occ.start)
		})
	})
</script>

<div class="search" role="dialog" aria-modal="true" aria-label="Search events">
	<div class="bar">
		<IconButton icon="back" label="Close search" onclick={onclose} />
		<input bind:this={input} bind:value={query} type="search" placeholder="Search titles and places" aria-label="Search titles and places" onkeydown={(e) => e.key === 'Escape' && onclose()} />
	</div>
	<div class="results">
		{#each results.slice(0, 100) as placed (placed.entry.item.fileId)}
			<EventRow {placed} dated={dayText(placed.occ.start, parts(app.today).y)} />
		{:else}
			{#if query.trim()}<p class="empty">No events match “{query.trim()}”.</p>{/if}
		{/each}
	</div>
</div>

<style>
	.search {
		position: fixed;
		inset: 0;
		z-index: 30;
		display: flex;
		flex-direction: column;
		background: var(--bg);
		padding-top: var(--safe-top);
	}
	.bar {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 8px 12px 8px 4px;
	}
	input {
		flex: 1;
		min-height: 48px;
		padding: 0 16px;
		border: none;
		border-radius: 999px;
		background: var(--surface-2);
		font-size: 17px;
		outline: none;
	}
	.results {
		flex: 1;
		overflow-y: auto;
		padding: 0 8px calc(24px + var(--safe-bottom));
	}
	.empty {
		margin: 24px 16px;
		color: var(--muted);
	}
</style>
