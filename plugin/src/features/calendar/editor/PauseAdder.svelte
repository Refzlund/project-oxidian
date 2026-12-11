<!--
	"Add a pause": one day, or a range (leave "to" empty for a single day).
	Written with the engine's `formatPause`, so it always reads back.
-->
<script lang="ts">
	import { formatPause } from '@oxidian/calendar'

	interface Props {
		items: string[]
		/** The day the date fields start on (the occurrence being edited, or the event's start). */
		day: string
		onchange: (items: string[]) => void
	}

	let { items, day, onchange }: Props = $props()

	let open = $state(false)
	// (Filled from `day` when the form opens; editing it afterwards is the person's choice.)
	let from = $state('')
	let to = $state('')
	const problem = $derived(!from ? 'Choose a day.' : to && to < from ? 'The range ends before it starts.' : null)

	function start() {
		from = day
		to = ''
		open = true
	}

	function add() {
		if (problem) return
		const entry = formatPause({ from, to: to || from })
		if (!items.includes(entry)) onchange([...items, entry])
		open = false
	}
</script>

{#if open}
	<div class="oxc-pause">
		<label>From <input type="date" bind:value={from} /></label>
		<label>To <input type="date" bind:value={to} min={from} aria-label="To (optional)" /></label>
		<button type="button" class="mod-cta" disabled={!!problem} onclick={add}>Add</button>
		<button type="button" onclick={() => (open = false)}>Cancel</button>
		{#if problem && to}<div class="oxc-pause-error">{problem}</div>{/if}
	</div>
{:else}
	<button type="button" class="oxc-pause-open" onclick={start}>Add a pause</button>
{/if}

<style>
	.oxc-pause {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--size-4-2);
		font-size: var(--font-ui-small);
	}
	.oxc-pause label {
		display: flex;
		align-items: center;
		gap: var(--size-4-1);
	}
	.oxc-pause-error {
		width: 100%;
		color: var(--text-error);
		font-size: var(--font-ui-smaller);
	}
	.oxc-pause-open {
		align-self: flex-start;
	}
</style>
