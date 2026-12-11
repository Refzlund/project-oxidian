<!--
	@component
	"Custom…" reminder: a number and a unit before the start, and for all-day events the time of
	day it rings. Writes the engine's canonical form (`formatReminder`).
-->
<script lang="ts">
	import { formatReminder, parseClock, type Reminder } from '@oxidian/calendar'
	import Button from '../components/Button.svelte'
	import Segmented from '../components/Segmented.svelte'
	import Sheet from '../components/Sheet.svelte'

	interface Props {
		open: boolean
		allDay: boolean
		onsave: (reminder: string) => void
		onclose: () => void
	}

	let { open, allDay, onsave, onclose }: Props = $props()
	let amount = $state(30)
	let unit = $state<'minute' | 'hour' | 'day' | 'week'>('minute')
	let at = $state('09:00')

	const minutesPer = { minute: 1, hour: 60, day: 1440, week: 10080 } as const
	const units = $derived((allDay ? (['day', 'week'] as const) : (['minute', 'hour', 'day', 'week'] as const)).map((value) => ({ value, label: `${value}s` })))

	$effect(() => {
		if (allDay && (unit === 'minute' || unit === 'hour')) unit = 'day'
	})

	const reminder = $derived.by((): Reminder | null => {
		const n = Math.round(amount)
		if (!Number.isFinite(n) || n < 0 || n > 9999) return null
		if (allDay) {
			const time = parseClock(at)
			if (time === null) return null
			return { kind: 'dayAt', days: n * (unit === 'week' ? 7 : 1), at: time }
		}
		return { kind: 'before', minutes: n * minutesPer[unit] }
	})
</script>

<Sheet {open} title="Custom reminder" {onclose}>
	<div class="custom">
		<label class="amount">
			<input type="number" min="0" max="9999" inputmode="numeric" bind:value={amount} aria-label="How many" />
			<span>{allDay ? 'before, at' : 'before the start'}</span>
		</label>
		<Segmented label="Unit" options={units} bind:value={unit} />
		{#if allDay}<label class="at">Time <input type="time" bind:value={at} /></label>{/if}
		{#if reminder}<p class="preview">{formatReminder(reminder)}</p>{/if}
	</div>
	{#snippet actions()}
		<Button variant="text" onclick={onclose}>Cancel</Button>
		<Button disabled={!reminder} onclick={() => reminder && onsave(formatReminder(reminder))}>Add</Button>
	{/snippet}
</Sheet>

<style>
	.custom {
		display: flex;
		flex-direction: column;
		gap: 16px;
		padding: 0 16px 8px;
	}
	.amount,
	.at {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	input {
		min-height: 48px;
		padding: 0 12px;
		border: 1px solid var(--outline);
		border-radius: var(--radius-s);
		background: var(--bg);
		font-size: 17px;
	}
	input[type='number'] {
		width: 100px;
	}
	.preview {
		margin: 0;
		padding: 10px 14px;
		border-radius: var(--radius-s);
		background: var(--primary-container);
		color: var(--on-primary-container);
		font-weight: 600;
	}
</style>
