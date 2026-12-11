<!--
	@component
	"Add a pause": one day, or a range of days, on which repetitions don't happen.
-->
<script lang="ts">
	import type { Day } from '@oxidian/calendar'
	import { pauseItem } from '../calendar/edit'
	import Button from '../components/Button.svelte'
	import Sheet from '../components/Sheet.svelte'

	interface Props {
		open: boolean
		/** The day to start from (the occurrence being edited). */
		day: Day
		onsave: (item: string) => void
		onclose: () => void
	}

	let { open, day, onsave, onclose }: Props = $props()
	let from = $state('')
	let to = $state('')

	$effect(() => {
		if (!open) return
		from = day
		to = day
	})
</script>

<Sheet {open} title="Add a pause" {onclose}>
	<div class="pause">
		<p>Repetitions that would start on these days don’t happen. The rule itself stays as it is.</p>
		<label>From <input type="date" bind:value={from} /></label>
		<label>Until <input type="date" bind:value={to} min={from} /></label>
	</div>
	{#snippet actions()}
		<Button variant="text" onclick={onclose}>Cancel</Button>
		<Button disabled={!from} onclick={() => onsave(pauseItem(from, to || from))}>Add pause</Button>
	{/snippet}
</Sheet>

<style>
	.pause {
		display: flex;
		flex-direction: column;
		gap: 14px;
		padding: 0 16px 8px;
	}
	p {
		margin: 0;
		color: var(--muted);
	}
	label {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
	}
	input {
		min-height: 48px;
		padding: 0 12px;
		border: 1px solid var(--outline);
		border-radius: var(--radius-s);
		background: var(--bg);
	}
</style>
